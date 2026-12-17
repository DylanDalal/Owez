/**
 * Estimated progress while a receipt is read. The parser doesn't report real
 * progress, so this fills over about 8 seconds and holds just short of full
 * if the scan runs longer. The page moves on as soon as the result arrives.
 */
export function ParseProgress() {
  return (
    <div
      role="progressbar"
      aria-label="Reading your receipt"
      className="h-2 w-full overflow-hidden rounded-full bg-[color:var(--border)]"
    >
      <div className="parse-progress h-full rounded-full bg-[color:var(--color-accent)]" />
    </div>
  );
}
