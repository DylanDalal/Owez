import { NextResponse } from "next/server";
import type { ParsedReceipt } from "@owez/shared";
import {
  AuthError,
  bearerToken,
  verifyIdToken,
} from "@/lib/server/verifyIdToken";
import { parseReceiptImage, UnreadableReceiptError } from "@/lib/server/receiptParser";
import { RateLimitError, enforceParseRateLimit } from "@/lib/server/rateLimit";

/**
 * POST /api/parse-receipt
 *
 * Accepts a multipart upload (field "receipt") and parses it with Google's
 * Gemini API (see lib/server/receiptParser.ts). The image is sent inline as
 * base64 and the output is constrained by a JSON schema, so the response maps
 * directly to ParsedReceipt.
 *
 * This route spends real money per call, so it is locked down:
 *   - Requires a Firebase ID token (Authorization: Bearer …) from a signed-in,
 *     NON-anonymous user. Anonymous uids are free to mint, so they're rejected.
 *   - Per-user burst + daily limits, plus a global circuit breaker
 *     (see lib/server/rateLimit.ts).
 *   - Upload must sniff as a real image and be under MAX_UPLOAD_BYTES.
 *
 * Setup:
 *   1. Create an API key at https://aistudio.google.com/apikey
 *   2. Put the key in .env.local:
 *        GEMINI_API_KEY=...
 *   3. (Optional) Override the model:
 *        GEMINI_MODEL=gemini-3.8-flash
 *   4. (Optional, recommended in prod) FIREBASE_SERVICE_ACCOUNT_JSON for
 *      durable per-user daily quotas.
 *   5. (Dev only) RECEIPT_PARSER_MOCK=true returns a canned receipt without
 *      calling Gemini, so the UI can be exercised with no key.
 */

/** iPhone photos are 2–5 MB; anything bigger than this isn't a receipt. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function jsonError(message: string, status: number, extra?: Record<string, string>) {
  return NextResponse.json({ error: message }, { status, headers: extra });
}

export async function POST(req: Request) {
  // --- 1. Who is asking? ---------------------------------------------------
  let uid: string;
  try {
    const user = await verifyIdToken(bearerToken(req));
    if (user.provider === "anonymous") {
      throw new AuthError("Sign in with Google or Apple to scan receipts.", 403);
    }
    uid = user.uid;
  } catch (e) {
    if (e instanceof AuthError) return jsonError(e.message, e.status);
    return jsonError("Could not verify your session.", 401);
  }

  // --- 3. Is the upload sane? ---------------------------------------------
  const declaredLength = Number(req.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_UPLOAD_BYTES * 1.1) {
    return jsonError("That photo is too large. Try one under 10 MB.", 413);
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return jsonError("Expected a multipart upload with a 'receipt' file.", 400);
  }
  const file = form.get("receipt");
  if (!(file instanceof File)) {
    return jsonError("Missing 'receipt' file", 400);
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return jsonError("That photo is too large. Try one under 10 MB.", 413);
  }
  if (file.size < 64) {
    return jsonError("That file doesn't look like a photo.", 415);
  }

  // Sniff the magic bytes up front so junk uploads are bounced before any
  // money is spent (and so the dev mock behaves like production).
  const buf = Buffer.from(await file.arrayBuffer());
  if (!sniffImageMime(buf)) {
    return jsonError(
      "That file isn't a supported photo. Use a JPEG, PNG, WEBP, or HEIC.",
      415,
    );
  }

  // --- 3b. Are they allowed to spend right now? (after validation, so a
  //     wrong-file fumble doesn't burn quota) ---------------------------
  try {
    await enforceParseRateLimit(uid);
  } catch (e) {
    if (e instanceof RateLimitError) {
      return jsonError(e.message, 429, { "Retry-After": String(e.retryAfterSec) });
    }
    // Rate limiter infrastructure failure shouldn't take the product down.
    console.error("[parse-receipt] rate limiter error:", e);
  }

  // --- 4. Parse ------------------------------------------------------------
  if (process.env.RECEIPT_PARSER_MOCK === "true" && process.env.NODE_ENV !== "production") {
    await new Promise((r) => setTimeout(r, 1200));
    return NextResponse.json(mockReceipt());
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error("[parse-receipt] GEMINI_API_KEY not set");
    return jsonError("Receipt scanning isn't configured on this server.", 503);
  }

  try {
    const image = await toGeminiImage(buf);
    return NextResponse.json(
      await parseReceiptImage(image, apiKey, process.env.GEMINI_MODEL || undefined),
    );
  } catch (e) {
    if (e instanceof UnsupportedImageError) return jsonError(e.message, 415);
    if (e instanceof UnreadableReceiptError) {
      return jsonError(
        "We couldn't read that photo. Get the whole receipt in focus, in good light, and try again.",
        422,
      );
    }
    // Never echo upstream error bodies to the client — they can include
    // request ids and model/org details we don't want to leak.
    console.error("[parse-receipt] upstream failure:", e);
    return jsonError(
      "Receipt scanning is busy right now. Please try again in a minute.",
      502,
    );
  }
}

class UnsupportedImageError extends Error {}

/** Canned response for local development without a Gemini key. */
function mockReceipt(): ParsedReceipt {
  return {
    merchant: "The Corner Bistro",
    items: [
      {
        name: "Margherita Pizza",
        priceCents: 1600,
        quantity: 1,
        modifiers: [{ name: "Extra basil", priceCents: 200 }],
      },
      { name: "House Salad", priceCents: 900, quantity: 2 },
      { name: "Lemonade", priceCents: 450, quantity: 1 },
      { name: "Craft Beer", priceCents: 700, quantity: 3 },
      { name: "Tiramisu", priceCents: 800, quantity: 1 },
    ],
    subtotalCents: 6750,
    taxCents: 557,
    tipCents: 0,
    totalCents: 7307,
  };
}

async function toGeminiImage(
  buf: Buffer,
): Promise<{ base64: string; mimeType: string }> {
  // Trust the sniffed bytes over the browser-provided type: a mislabeled
  // image (e.g. a WEBP sent as image/jpeg) makes the vision model misread or
  // reject it.
  const mime = sniffImageMime(buf);
  if (!mime) {
    throw new UnsupportedImageError(
      "That file isn't a supported photo. Use a JPEG, PNG, WEBP, or HEIC.",
    );
  }

  // Convert HEIC/HEIF (the default iPhone photo format) to plain JPEG so every
  // phone photo reaches the model in the same well-supported format.
  if (mime === "image/heic" || mime === "image/heif") {
    const jpeg = await heicToJpeg(buf);
    return { base64: jpeg.toString("base64"), mimeType: "image/jpeg" };
  }

  return { base64: buf.toString("base64"), mimeType: mime };
}

/** Convert a HEIC/HEIF image to JPEG. Lazily loads the (wasm-backed) converter
 *  so it's only pulled in when an Apple photo actually arrives. */
async function heicToJpeg(buf: Buffer): Promise<Buffer> {
  const convert = (await import("heic-convert")).default;
  // NB: heic-convert's @types declare `buffer: ArrayBufferLike`, but at runtime
  // it requires a Buffer/Uint8Array (it calls array.slice and spreads it). An
  // ArrayBuffer throws, so we pass the Buffer and cast past the wrong type.
  const out = await convert({
    buffer: buf as unknown as ArrayBufferLike,
    format: "JPEG",
    quality: 0.92,
  });
  return Buffer.from(out);
}

/** Detect image type from magic bytes for the formats Gemini accepts,
 *  plus HEIC/HEIF (which we convert before sending). */
function sniffImageMime(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  // ISO-BMFF (HEIC/HEIF): "ftyp" box at offset 4, brand at offset 8.
  if (buf.length >= 12 && buf.toString("ascii", 4, 8) === "ftyp") {
    const brand = buf.toString("ascii", 8, 12);
    const heicBrands = ["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "heif"];
    if (heicBrands.includes(brand)) return "image/heic";
  }
  return null;
}
