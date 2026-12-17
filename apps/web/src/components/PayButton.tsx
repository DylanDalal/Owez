"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { centsToDollarString, type PayLink } from "@owez/shared";
import { centsToDisplay } from "@/lib/format";

/**
 * Pay button for one payment method. Venmo and Cash App links carry the amount,
 * so they open directly. Zelle can't be relied on to prefill anything, so it
 * opens a sheet with the number and amount to copy first.
 */
export function PayButton({
  link,
  amountCents,
  recipient,
  className,
}: {
  link: PayLink;
  amountCents: number;
  recipient?: string;
  className: string;
}) {
  const [open, setOpen] = useState(false);
  const { phone } = link;

  if (!phone) {
    return (
      <a href={link.url} target="_blank" rel="noopener noreferrer" className={className}>
        {link.label}
      </a>
    );
  }
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {link.label}
      </button>
      {/* Portalled: the sticky bar's backdrop-filter would otherwise trap a
          fixed overlay inside the bar. */}
      {open && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Pay with Zelle"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="card w-full rounded-b-none p-5 sm:max-w-sm sm:rounded-[18px]">
            <div className="flex items-start justify-between gap-3">
              <h2 className="font-display text-lg font-bold">
                Zelle {recipient ?? "them"} {centsToDisplay(amountCents)}
              </h2>
              <button
                type="button"
                aria-label="Close"
                className="btn btn-ghost !px-3"
                onClick={() => setOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="mt-4 space-y-2">
              <CopyRow label="Phone" shown={formatPhone(phone)} value={phone} />
              <CopyRow
                label="Amount"
                shown={centsToDisplay(amountCents)}
                value={centsToDollarString(amountCents)}
              />
            </div>
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary mt-4 w-full"
            >
              {link.url.startsWith("sms:") ? "Send a text instead" : "Open my bank"}
            </a>
            <p className="mt-3 text-xs text-[color:var(--muted)]">
              Some banks don&apos;t fill in the details or say the code is
              invalid. If so, open Zelle in your bank app and paste these in.
            </p>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

function CopyRow({ label, shown, value }: { label: string; shown: string; value: string }) {
  const [status, setStatus] = useState("Copy");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Copied");
    } catch {
      setStatus("Copy failed");
    }
    setTimeout(() => setStatus("Copy"), 1500);
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-[color:var(--border)] px-3 py-2">
      <div className="min-w-0">
        <div className="text-xs text-[color:var(--muted)]">{label}</div>
        <div className="select-text font-semibold tabular-nums">{shown}</div>
      </div>
      <button type="button" className="btn !px-3 !py-1.5 text-sm" onClick={() => void copy()}>
        {status}
      </button>
    </div>
  );
}

function formatPhone(phone: string): string {
  const m = /^1?(\d{3})(\d{3})(\d{4})$/.exec(phone.replace(/\D/g, ""));
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : phone;
}
