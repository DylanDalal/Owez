"use client";

import { useState } from "react";

/** Asks for a bill name before its share link is handed out. */
export function NameBillForm({
  initialName = "",
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initialName?: string;
  submitLabel: string;
  onSubmit: (name: string) => void | Promise<void>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await onSubmit(name.trim());
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)}>
      <h2 className="font-display text-lg font-bold">Name your bill</h2>
      <p className="mt-1 text-sm text-[color:var(--muted)]">
        Friends see this when you send them the link.
      </p>
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        placeholder="Dinner at Lucali"
        aria-label="Bill name"
        maxLength={80}
        className="mt-3"
      />
      <div className="mt-4 flex gap-2">
        {onCancel && (
          <button type="button" className="btn flex-1" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button
          type="submit"
          className="btn btn-primary flex-1"
          disabled={!name.trim() || busy}
        >
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
