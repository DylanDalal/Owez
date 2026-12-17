import type { PaymentMethods } from "./types.js";

/**
 * Builders for pay-me deep links. All of these are URLs — on iOS the venmo://
 * and cashapp web URLs will jump into the respective apps if installed and
 * fall back gracefully otherwise.
 */

/** Convert integer cents to a dollar string like "12.34" (no currency symbol). */
export function centsToDollarString(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const remainder = abs % 100;
  return `${sign}${dollars}.${remainder.toString().padStart(2, "0")}`;
}

/**
 * Venmo deep link. The venmo:// scheme opens the app directly; if you want a
 * universal link that works on desktop too, use venmoWebLink().
 */
export function venmoDeepLink(opts: {
  username: string;
  amountCents: number;
  note: string;
}): string {
  const params = new URLSearchParams({
    txn: "pay",
    recipients: opts.username,
    amount: centsToDollarString(opts.amountCents),
    note: opts.note,
  });
  return `venmo://paycharge?${params.toString()}`;
}

export function venmoWebLink(opts: {
  username: string;
  amountCents: number;
  note: string;
}): string {
  const params = new URLSearchParams({
    txn: "pay",
    audience: "private",
    amount: centsToDollarString(opts.amountCents),
    note: opts.note,
  });
  return `https://venmo.com/${encodeURIComponent(opts.username)}?${params.toString()}`;
}

/** Cash App universal link — opens the app on mobile, the web page on desktop. */
export function cashAppLink(opts: {
  cashtag: string;
  amountCents: number;
}): string {
  const tag = opts.cashtag.startsWith("$") ? opts.cashtag.slice(1) : opts.cashtag;
  return `https://cash.app/$${encodeURIComponent(tag)}/${centsToDollarString(opts.amountCents)}`;
}

/**
 * Zelle link: the same URL bank apps encode in their Zelle QR codes. It opens
 * Zelle's own page, where the payer picks their bank (remembered next time) and
 * is sent on to that bank with the recipient and amount attached.
 *
 * The format is undocumented. It was read from the validation code on
 * enroll.zellepay.com in December 2026: `data` is base64 JSON, unknown fields
 * are rejected, name is 1-50 chars, note is at most 200, and amount is a
 * string with exactly two decimals. How much gets prefilled is up to the bank.
 *
 * Returns null when the phone isn't a US number, which is all Zelle supports.
 */
export function zelleLink(opts: {
  phone: string;
  amountCents: number;
  note: string;
  creatorName?: string;
}): string | null {
  const token = opts.phone.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (token.length !== 10) return null;
  const json = JSON.stringify({
    name: zelleText(opts.creatorName ?? "", 50) || token,
    token,
    action: "payment",
    amount: centsToDollarString(opts.amountCents),
    currency: "USD",
    note: zelleText(opts.note, 200),
  });
  // btoa only takes Latin-1, so write anything past ASCII as a JSON escape.
  const ascii = json.replace(
    /[^\x00-\x7f]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `https://enroll.zellepay.com/qr-codes?data=${encodeURIComponent(btoa(ascii))}`;
}

/**
 * Zelle's page rejects control characters and HTML-escapes & < > " ' before
 * handing text to the bank, which would show up as "&amp;" in the memo.
 */
function zelleText(value: string, maxChars: number): string {
  const clean = value
    .replace(/'/g, "\u2019")
    .replace(/&/g, "+")
    .replace(/[<>"]/g, "")
    .replace(/[^\p{L}\p{P}\p{N}\p{Z}\p{S}]+/gu, " ")
    .trim();
  return Array.from(clean).slice(0, maxChars).join("").trim();
}

/** Fallback for phone numbers zelleLink can't handle: a prefilled text. */
export function zelleSmsFallback(opts: {
  phone: string;
  amountCents: number;
  creatorName?: string;
}): string {
  const body = `Sending $${centsToDollarString(opts.amountCents)} via Zelle${
    opts.creatorName ? ` to ${opts.creatorName}` : ""
  } at ${opts.phone}`;
  return `sms:${opts.phone}?body=${encodeURIComponent(body)}`;
}

/** Convenience: build all available pay links for a given owed amount. */
export function buildPayLinks(opts: {
  methods: PaymentMethods;
  amountCents: number;
  note: string;
  creatorName?: string;
}): Array<{ kind: "venmo" | "cashapp" | "zelle"; label: string; url: string }> {
  const out: Array<{ kind: "venmo" | "cashapp" | "zelle"; label: string; url: string }> = [];
  if (opts.methods.venmo) {
    out.push({
      kind: "venmo",
      label: "Pay with Venmo",
      url: venmoWebLink({
        username: opts.methods.venmo,
        amountCents: opts.amountCents,
        note: opts.note,
      }),
    });
  }
  if (opts.methods.cashapp) {
    out.push({
      kind: "cashapp",
      label: "Pay with Cash App",
      url: cashAppLink({
        cashtag: opts.methods.cashapp,
        amountCents: opts.amountCents,
      }),
    });
  }
  if (opts.methods.zellePhone) {
    out.push({
      kind: "zelle",
      label: "Pay with Zelle",
      url:
        zelleLink({
          phone: opts.methods.zellePhone,
          amountCents: opts.amountCents,
          note: opts.note,
          creatorName: opts.creatorName,
        }) ??
        zelleSmsFallback({
          phone: opts.methods.zellePhone,
          amountCents: opts.amountCents,
          creatorName: opts.creatorName,
        }),
    });
  }
  return out;
}
