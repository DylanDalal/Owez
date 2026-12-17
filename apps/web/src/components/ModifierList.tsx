import type { ItemModifier } from "@owez/shared";
import { centsToDisplay } from "@/lib/format";

/** Read-only add-ons shown beneath an item. Already included in its price. */
export function ModifierList({ modifiers }: { modifiers?: ItemModifier[] }) {
  if (!modifiers?.length) return null;
  return (
    <ul className="space-y-0.5 border-l-2 border-[color:var(--border)] pl-3 text-sm text-[color:var(--muted)]">
      {modifiers.map((m, i) => (
        <li key={i} className="flex justify-between gap-3">
          <span className="min-w-0 break-words">{m.name}</span>
          <span className="shrink-0 tabular-nums">
            +{centsToDisplay(m.priceCents)}
          </span>
        </li>
      ))}
    </ul>
  );
}
