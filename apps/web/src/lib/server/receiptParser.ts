import {
  distributeCentsEvenly,
  priceItem,
  sumDiscounts,
  type Discount,
  type ItemModifier,
  type ParsedReceipt,
} from "@owez/shared";

/**
 * Receipt photo → ParsedReceipt, via the Gemini Interactions API.
 *
 * Server-only (it takes the API key). Kept apart from the route so it can be
 * run directly on an image: see scripts/test-parse.mjs.
 *
 * The model only transcribes: it reports line totals as printed. Dividing by
 * quantity, checking sums and dropping $0 lines all happen in code below.
 */

const GEMINI_URL =
  "https://generativelanguage.googleapis.com/v1beta/interactions";

/**
 * Tried in order when Gemini is overloaded, rate limited or slow. GEMINI_MODEL
 * replaces the first one.
 *
 * Don't swap in a lite model to save time: on a tilted receipt they shift
 * prices onto the wrong items, and since the sum still matches, nothing below
 * can catch it.
 */
const DEFAULT_MODEL = "gemini-3.6-flash";
const FALLBACK_MODEL = "gemini-3.8-flash";

/** Per attempt. Two attempts have to fit in one request the user waits on. */
const GEMINI_TIMEOUT_MS = 25_000;

/** The photo can't be read (blurry, cropped, not a receipt). */
export class UnreadableReceiptError extends Error {}

/** Gemini is busy, rate limited or down — worth trying another model. */
class GeminiUnavailableError extends Error {}

const RECEIPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    legible: {
      type: "boolean",
      description:
        "False if this is not a receipt, or is too blurry, dark or cropped to read the item names and prices with confidence.",
    },
    // Never read back. Writing the lines out before the items is what keeps
    // each price on its own line when the photo is tilted.
    rows: {
      type: "array",
      items: { type: "string" },
      description:
        "Every printed line from the first item through the total, top to bottom, exactly as printed with its own amount at the end. End a line that has no amount with '-'. Follow the tilt of the paper when matching an amount to its line.",
    },
    merchant: { type: ["string", "null"] },
    currency: {
      type: ["string", "null"],
      description: "ISO 4217 code, e.g. USD or EUR. Null if unclear.",
    },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          quantity: { type: "number" },
          line_total: {
            type: ["number", "null"],
            description:
              "Amount charged for the whole line (all units), excluding modifiers. 0 if no price is printed; null only if a price is printed but unreadable.",
          },
          modifiers: {
            type: "array",
            description:
              "Add-ons or customizations printed under this item. Empty if none.",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                name: { type: "string" },
                line_total: {
                  type: ["number", "null"],
                  description:
                    "Amount printed for the modifier. 0 if no price is printed; null only if a price is printed but unreadable.",
                },
              },
              required: ["name", "line_total"],
            },
          },
        },
        required: ["name", "quantity", "line_total", "modifiers"],
      },
    },
    discounts: {
      type: "array",
      description: "Every coupon, promotion, comp and discount. Empty if none.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string", description: "As printed." },
          amount: { type: "number", description: "As a positive number." },
        },
        required: ["name", "amount"],
      },
    },
    subtotal: { type: ["number", "null"] },
    tax: { type: ["number", "null"] },
    tip: {
      type: ["number", "null"],
      description:
        "Tip, gratuity or service charge actually charged. Null if only suggested amounts are printed.",
    },
    total: { type: ["number", "null"] },
  },
  required: [
    "legible",
    "rows",
    "merchant",
    "currency",
    "items",
    "discounts",
    "subtotal",
    "tax",
    "tip",
    "total",
  ],
} as const;

export interface GeminiReceipt {
  legible: boolean;
  merchant: string | null;
  currency: string | null;
  items: Array<{
    name: string;
    quantity: number;
    line_total: number | null;
    modifiers: Array<{ name: string; line_total: number | null }>;
  }>;
  discounts: Array<{ name: string; amount: number }>;
  subtotal: number | null;
  tax: number | null;
  tip: number | null;
  total: number | null;
}

const INSTRUCTIONS = [
  "You are a meticulous receipt parser. Transcribe this receipt exactly as printed.",
  "Rules:",
  "- If you cannot read the item names and prices with confidence, set legible to false and return no items. Never guess or invent items.",
  "- First transcribe rows, then build the items strictly from those rows. Many lines have no price of their own (e.g. 'Oat Milk', 'Over Easy'); never give them a neighbour's price.",
  "- Include EVERY line item, in order. Do not merge repeated lines, skip lines, or invent items.",
  "- quantity is the count printed for that line (1 if none is shown); leave it out of the name. A number that is part of a product name, size or weight is not a quantity.",
  "- line_total is the amount charged for the whole line. Copy it as printed; do not divide it by the quantity. If only a unit price is printed, multiply it by the quantity.",
  "- Add-ons, options and customizations printed beneath an item (often indented or prefixed with +, e.g. 'Pancakes 10.00' then '+ Chocolate chips 4.00') are modifiers of that item, NOT separate items. Leave their price out of the item's line_total. If the receipt prints a quantity before each item, a line without one is a modifier of the item above it (e.g. 'side Fries 4.00'). Otherwise, standalone dishes and drinks are never modifiers.",
  "- Coupons and discounts (negative amounts, often shown as 1.00- or -1.00) go in discounts, never in items.",
  "- Mandatory fees that are not gratuity (delivery, bag, card surcharge) are items.",
  "- Suggested tip or gratuity tables are not a tip. Do not fold tax or tip into item prices.",
  "- All money amounts are in the main currency unit (e.g. 12.50), never cents.",
  "- Read digits precisely; check that line totals plus modifiers, less discounts, agree with the subtotal.",
].join("\n");

/** Read a receipt photo with Gemini and normalize it to cents. */
export async function parseReceiptImage(
  image: { base64: string; mimeType: string },
  apiKey: string,
  model: string = DEFAULT_MODEL,
): Promise<ParsedReceipt> {
  try {
    return normalizeReceipt(await callGemini(image, apiKey, model));
  } catch (e) {
    if (!(e instanceof GeminiUnavailableError) || model === FALLBACK_MODEL) {
      throw e;
    }
    console.warn(`[receiptParser] ${model} unavailable, falling back:`, e.message);
    return normalizeReceipt(await callGemini(image, apiKey, FALLBACK_MODEL));
  }
}

async function callGemini(
  image: { base64: string; mimeType: string },
  apiKey: string,
  model: string,
): Promise<GeminiReceipt> {
  let res: Response;
  let body: string;
  try {
    res = await fetch(GEMINI_URL, {
      method: "POST",
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
        "Api-Revision": "2026-05-20",
      },
      body: JSON.stringify({
        model,
        // Interactions are kept for later retrieval by default. Receipts
        // aren't ours to leave lying around, and nothing reads them back.
        store: false,
        input: [
          { type: "text", text: INSTRUCTIONS },
          // High resolution lets the model read small line-item text.
          {
            type: "image",
            data: image.base64,
            mime_type: image.mimeType,
            resolution: "high",
          },
        ],
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: RECEIPT_SCHEMA,
        },
        // Thinking tokens count toward max_output_tokens, hence the headroom.
        generation_config: { thinking_level: "low", max_output_tokens: 16384 },
      }),
    });
    body = await res.text();
  } catch (e) {
    throw new GeminiUnavailableError(e instanceof Error ? e.message : String(e));
  }

  if (!res.ok) {
    const message = `Gemini request failed (${res.status}): ${body}`;
    throw res.status === 429 || res.status >= 500
      ? new GeminiUnavailableError(message)
      : new Error(message);
  }

  const json = JSON.parse(body) as {
    status?: string;
    steps?: Array<{
      type?: string;
      content?: Array<{ type?: string; text?: string }>;
    }>;
  };
  // "incomplete" means the JSON was cut off, so don't try to parse it.
  if (json.status !== "completed") {
    throw new Error(`Gemini returned status ${json.status ?? "unknown"}`);
  }
  const text = (json.steps ?? [])
    .filter((s) => s.type === "model_output")
    .flatMap((s) => s.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("");
  if (!text) throw new Error("Gemini response missing output text");
  return JSON.parse(text) as GeminiReceipt;
}

/** One receipt line in cents, with amounts covering all of its units. */
interface Line {
  name: string;
  quantity: number;
  totalCents: number;
  modifiers: ItemModifier[];
}

/** Map the model output into our ParsedReceipt shape (cents-based). */
export function normalizeReceipt(parsed: GeminiReceipt): ParsedReceipt {
  const lines: Line[] = parsed.items
    .map((it) => ({
      name: it.name.trim() || "Item",
      // Weights ("1.24 lb") aren't claimable units; treat those as one item.
      quantity: Number.isInteger(it.quantity) && it.quantity > 0 ? it.quantity : 1,
      totalCents: toCents(it.line_total),
      // $0 options ("no onions") are noise to friends claiming items.
      modifiers: it.modifiers
        .map((m) => ({
          name: m.name.replace(/^[+\s]+/, "").trim() || "Add-on",
          priceCents: toCents(m.line_total),
        }))
        .filter((m) => m.priceCents > 0),
    }))
    .map(absorbPricedOption)
    .filter((l) => lineSum(l) > 0);

  if (!parsed.legible || lines.length === 0) {
    throw new UnreadableReceiptError("Receipt not legible");
  }

  const subtotalCents = toCents(parsed.subtotal);
  const tipCents = toCents(parsed.tip);
  const totalCents = toCents(parsed.total);
  const discounts: Discount[] = parsed.discounts
    .map((d) => ({
      name: d.name.trim() || "Discount",
      priceCents: Math.abs(toCents(d.amount)),
    }))
    .filter((d) => d.priceCents > 0);
  const checked = reconcile(lines, {
    subtotalCents,
    taxCents: toCents(parsed.tax),
    tipCents,
    totalCents,
    discountCents: sumDiscounts(discounts),
  });

  // A price that was printed but unreadable also lands at $0. Dropping that
  // one silently would lose a real charge, so say what was left out.
  const unreadable = parsed.items.flatMap((it) => [
    ...(it.line_total == null ? [it.name || "an item"] : []),
    ...it.modifiers
      .filter((m) => m.line_total == null)
      .map((m) => m.name || "an add-on"),
  ]);
  const currency = parsed.currency?.trim().toUpperCase();
  const warning = [
    currency && currency !== "USD"
      ? `This receipt is in ${currency}. Owez doesn't convert currencies, so amounts are shown and requested as dollars.`
      : "",
    unreadable.length > 0
      ? `Couldn't read a price for ${unreadable.join(", ")}. Check the photo and add it if needed.`
      : "",
    checked.warning ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const result: ParsedReceipt = {
    items: checked.lines.flatMap(toUnitPricedItems),
    subtotalCents,
    taxCents: checked.taxCents,
    tipCents,
    totalCents,
  };
  if (parsed.merchant) result.merchant = parsed.merchant;
  if (checked.discountCents > 0) result.discounts = discounts;
  if (warning) result.warning = warning;
  return result;
}

/**
 * Some tills print a $0 parent with the real charge on its one option
 * ("pad thai 0.00" / "chicken pad thai 20.50"). Show that as a single item.
 */
function absorbPricedOption(line: Line): Line {
  const [option, ...rest] = line.modifiers;
  if (line.totalCents !== 0 || !option || rest.length > 0) return line;
  const repeatsName = option.name.toLowerCase().includes(line.name.toLowerCase());
  return {
    ...line,
    name: repeatsName ? option.name : `${line.name} (${option.name})`,
    totalCents: option.priceCents,
    modifiers: [],
  };
}

/**
 * Turn a line total into per-unit prices without losing cents. 3 for $5.47
 * can't be three equal units, so it becomes 1 × $1.83 and 2 × $1.82.
 */
function toUnitPricedItems(line: Line): ParsedReceipt["items"] {
  const base = distributeCentsEvenly(line.totalCents, line.quantity);
  const modifiers = line.modifiers.map((m) =>
    distributeCentsEvenly(m.priceCents, line.quantity),
  );
  const out: ParsedReceipt["items"] = [];
  let previousKey = "";
  for (let unit = 0; unit < line.quantity; unit++) {
    const key = [base, ...modifiers].map((shares) => shares[unit]).join();
    if (key === previousKey) {
      out[out.length - 1]!.quantity++;
      continue;
    }
    previousKey = key;
    out.push(
      priceItem(
        { name: line.name, priceCents: 0, quantity: 1 },
        base[unit]!,
        line.modifiers.map((m, i) => ({
          name: m.name,
          priceCents: modifiers[i]![unit]!,
        })),
      ),
    );
  }
  return out;
}

interface Totals {
  subtotalCents: number;
  taxCents: number;
  tipCents: number;
  totalCents: number;
  discountCents: number;
}

/**
 * Check the lines against the printed totals. When they disagree, try the few
 * ways a receipt is commonly misread and keep one only if it makes the numbers
 * agree to the cent. Otherwise leave everything alone and warn.
 */
function reconcile(
  lines: Line[],
  totals: Totals,
): { lines: Line[]; taxCents: number; discountCents: number; warning?: string } {
  const { subtotalCents, taxCents, tipCents, totalCents, discountCents } = totals;
  const asRead = { lines, taxCents, discountCents };

  const readings = [
    lines,
    // The item price already included its add-ons.
    lines.map((l) => ({
      ...l,
      totalCents: l.totalCents - lineSum({ ...l, totalCents: 0 }),
    })),
    // The amounts were unit prices, not line totals.
    lines.map((l) => ({
      ...l,
      totalCents: l.totalCents * l.quantity,
      modifiers: l.modifiers.map((m) => ({
        ...m,
        priceCents: m.priceCents * l.quantity,
      })),
    })),
  ].filter((r) => r.every((l) => l.totalCents >= 0));

  if (totalCents > 0) {
    for (const reading of readings) {
      const sum = sumLines(reading);
      const beforeTip = totalCents - tipCents;
      if (near(sum - discountCents + taxCents, beforeTip)) {
        return { ...asRead, lines: reading };
      }
      // Prices already include tax (VAT). Adding it again would double charge.
      if (near(sum - discountCents, beforeTip)) {
        return { lines: reading, taxCents: 0, discountCents };
      }
      // Prices are already net of the discount.
      if (near(sum + taxCents, beforeTip)) {
        return { lines: reading, taxCents, discountCents: 0 };
      }
    }
  }
  if (subtotalCents > 0) {
    for (const reading of readings) {
      const sum = sumLines(reading);
      if (near(sum, subtotalCents) || near(sum - discountCents, subtotalCents)) {
        return { ...asRead, lines: reading };
      }
    }
  }

  return {
    ...asRead,
    warning:
      subtotalCents > 0 || totalCents > 0
        ? "Item prices don't add up to the receipt total. Please review."
        : "Couldn't verify item prices. No total on receipt.",
  };
}

/** Equal to within a cent of rounding. */
function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1;
}

function lineSum(line: Line): number {
  return line.modifiers.reduce((s, m) => s + m.priceCents, line.totalCents);
}

function sumLines(lines: Line[]): number {
  return lines.reduce((s, l) => s + lineSum(l), 0);
}

function toCents(value: number | null | undefined): number {
  if (value == null || Number.isNaN(value)) return 0;
  return Math.round(value * 100);
}
