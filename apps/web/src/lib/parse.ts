import type { ParsedReceipt } from "@owez/shared";
import { getFirebase } from "./firebase";

/** Plenty to read small print; phone photos are two to three times this. */
const MAX_PHOTO_PX = 2000;

/**
 * Re-encode a photo as a smaller JPEG before upload. It keeps us clear of
 * hosting body-size limits, speeds up slow connections, and drops the GPS
 * location phones embed. Falls back to the original when the browser can't
 * decode it (HEIC outside Safari), which the server converts instead.
 */
async function shrinkPhoto(file: File): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });
    const scale = Math.min(1, MAX_PHOTO_PX / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    // JPEG has no transparency; without this, clear PNG areas turn black.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.88),
    );
    return blob ? new File([blob], "receipt.jpg", { type: "image/jpeg" }) : file;
  } catch {
    return file;
  }
}

/**
 * Client wrapper for POST /api/parse-receipt.
 *
 * Attaches the signed-in user's Firebase ID token (the route rejects
 * anonymous and unauthenticated callers) and turns the route's JSON error
 * envelope into a plain Error with a message safe to show in the UI.
 */
export async function parseReceiptFile(file: File): Promise<ParsedReceipt> {
  const { auth } = getFirebase();
  const user = auth.currentUser;
  if (!user || user.isAnonymous) {
    throw new Error("Sign in with Google or Apple to scan receipts.");
  }
  const token = await user.getIdToken();

  const fd = new FormData();
  fd.append("receipt", await shrinkPhoto(file));

  let res: Response;
  try {
    res = await fetch("/api/parse-receipt", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: fd,
    });
  } catch {
    throw new Error("Couldn't reach the server. Check your connection and try again.");
  }

  if (!res.ok) {
    let message = "We couldn't read that receipt. Try a clearer photo.";
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // non-JSON body (e.g. a hosting-layer 413/504) — keep the generic copy
      if (res.status === 413) message = "That photo is too large. Try one under 10 MB.";
      if (res.status === 504) message = "That took too long. Try again with a smaller photo.";
    }
    throw new Error(message);
  }
  return (await res.json()) as ParsedReceipt;
}
