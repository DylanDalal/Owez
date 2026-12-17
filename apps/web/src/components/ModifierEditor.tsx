"use client";

import { basePriceCents, priceItem } from "@owez/shared";
import type { BillItem, ItemModifier } from "@owez/shared";
import { CentsInput } from "@/components/CentsInput";

/** Editable add-ons beneath an item row on the create page. */
export function ModifierEditor({
  item,
  onChange,
}: {
  item: BillItem;
  onChange: (item: BillItem) => void;
}) {
  const modifiers = item.modifiers ?? [];

  function setModifiers(next: ItemModifier[]) {
    onChange(priceItem(item, basePriceCents(item), next));
  }
  function patch(index: number, change: Partial<ItemModifier>) {
    setModifiers(
      modifiers.map((m, i) => (i === index ? { ...m, ...change } : m)),
    );
  }

  return (
    <div className="mt-2 space-y-2 pl-4">
      {modifiers.map((m, i) => (
        <div key={i} className="grid grid-cols-[1fr_90px_auto] gap-2">
          <input
            value={m.name}
            onChange={(e) => patch(i, { name: e.target.value })}
            placeholder="Add-on"
            aria-label={`Add-on name for ${item.name || "item"}`}
          />
          <CentsInput
            cents={m.priceCents}
            onChange={(c) => patch(i, { priceCents: c })}
          />
          <button
            type="button"
            aria-label={`Remove ${m.name || "add-on"}`}
            className="btn btn-ghost !px-3"
            onClick={() => setModifiers(modifiers.filter((_, x) => x !== i))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className="text-xs text-[color:var(--muted)] underline"
        onClick={() => setModifiers([...modifiers, { name: "", priceCents: 0 }])}
      >
        + Add-on
      </button>
    </div>
  );
}
