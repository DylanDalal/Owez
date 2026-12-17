import type { Discount } from "@owez/shared";
import { centsToDisplay } from "@/lib/format";

/** Takes the place of a quantity, which discounts don't have. */
export function DiscountTag() {
  return (
    <span className="discount-text text-[10px] font-bold tracking-wide">
      DISCOUNT
    </span>
  );
}

/** Read-only discount line on a shared bill. */
export function DiscountRow({ discount }: { discount: Discount }) {
  return (
    <div className="discount-text flex items-baseline justify-between gap-3">
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="truncate">{discount.name}</span>
        <DiscountTag />
      </span>
      <span className="shrink-0 tabular-nums">
        -{centsToDisplay(discount.priceCents)}
      </span>
    </div>
  );
}
