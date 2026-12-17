"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { basePriceCents, priceItem, sumDiscounts } from "@owez/shared";
import type { Bill, BillItem, Discount, PaymentMethods } from "@owez/shared";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { SignInGate } from "@/components/SignInGate";
import { AdSlot } from "@/components/AdSlot";
import { useAuth } from "@/lib/auth";
import { createBill, makeId, newBillId } from "@/lib/bills";
import { upsertProfile } from "@/lib/profiles";
import { parseReceiptFile } from "@/lib/parse";
import { CentsInput } from "@/components/CentsInput";
import { DiscountTag } from "@/components/DiscountRow";
import { ModifierEditor } from "@/components/ModifierEditor";
import { NameBillForm } from "@/components/NameBillForm";
import { ParseProgress } from "@/components/ParseProgress";
import { SwipeToDelete } from "@/components/SwipeToDelete";
import { centsToDisplay } from "@/lib/format";

/**
 * Create flow, three stages:
 *   upload  — pick a photo (camera or file)
 *   parsing — waiting on Gemini
 *   edit    — show the parsed receipt, let the user correct mistakes
 *   saving  — in-flight Firestore write
 *
 * On save: also back-fills blank fields on the user's UserProfile so the
 * next receipt auto-populates its payment handles.
 */
function QuantityInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [raw, setRaw] = useState<string | null>(null);
  const display = raw !== null ? raw : String(value);

  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      value={display}
      onFocus={() => setRaw(String(value))}
      onChange={(e) => setRaw(e.target.value.replace(/\D/g, ""))}
      onBlur={() => {
        onChange(Math.max(1, Number(raw) || 1));
        setRaw(null);
      }}
      className="tabular-nums"
    />
  );
}

export default function NewBillPage() {
  return (
    <SignInGate>
      <NewBillInner />
    </SignInGate>
  );
}

type Stage = "upload" | "parsing" | "edit" | "saving";

function NewBillInner() {
  const { user, profile } = useAuth();
  const router = useRouter();
  const libraryRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);

  const [stage, setStage] = useState<Stage>("upload");
  const [error, setError] = useState<string | null>(null);

  // Editor state — lives across parse → edit → save.
  const [title, setTitle] = useState("");
  // The title starts as whatever merchant name the parser read, so creating
  // the link asks for a name unless the user has typed one themselves.
  const [titleConfirmed, setTitleConfirmed] = useState(false);
  const [namePromptOpen, setNamePromptOpen] = useState(false);
  const [items, setItems] = useState<BillItem[]>([]);
  const [taxCents, setTaxCents] = useState(0);
  const [tipCents, setTipCents] = useState(0);
  const [discounts, setDiscounts] = useState<Discount[]>([]);
  const [venmo, setVenmo] = useState("");
  const [cashapp, setCashapp] = useState("");
  const [zellePhone, setZellePhone] = useState("");
  const [parseWarning, setParseWarning] = useState<string | null>(null);
  // What the receipt itself said the total was — shown next to our computed
  // total so a misread line item is obvious at a glance.
  const [receiptTotalCents, setReceiptTotalCents] = useState<number | null>(null);
  /** Tip as printed on the receipt. We don't auto-apply it, but the printed
   *  total includes it, so the mismatch check has to account for it. */
  const [receiptTipCents, setReceiptTipCents] = useState(0);
  // Object URL of the picked photo so the user can check items against it.
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoOpen, setPhotoOpen] = useState(false);

  useEffect(() => {
    return () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    };
  }, [photoUrl]);

  // Prefill payment handles from the user's profile (if any).
  useEffect(() => {
    if (!profile) return;
    if (!venmo && profile.venmo) setVenmo(profile.venmo);
    if (!cashapp && profile.cashapp) setCashapp(profile.cashapp);
    if (!zellePhone && profile.zellePhone) setZellePhone(profile.zellePhone);
    // Intentionally only runs when profile resolves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  const subtotalCents = useMemo(
    () => items.reduce((acc, it) => acc + it.priceCents * it.quantity, 0),
    [items],
  );
  const discountCents = sumDiscounts(discounts);
  const totalCents = subtotalCents - discountCents + taxCents + tipCents;

  async function handleFilePicked(file: File) {
    setError(null);
    setStage("parsing");
    setPhotoUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
    try {
      const parsed = await parseReceiptFile(file);

      setTitle(parsed.merchant ?? "");
      setTitleConfirmed(false);
      setItems(
        parsed.items.map((it) => ({
          id: makeId(),
          name: it.name,
          priceCents: it.priceCents,
          quantity: it.quantity || 1,
          ...(it.modifiers ? { modifiers: it.modifiers } : {}),
        })),
      );
      setTaxCents(parsed.taxCents);
      setDiscounts(parsed.discounts ?? []);
      // Don't auto-fill tip from the parser — auto-gratuity lines and OCR
      // misreads have charged friends for tips the creator never meant to
      // add. Start at 0 and let the user pick 15/18/20% or type a value.
      setTipCents(0);
      setReceiptTotalCents(parsed.totalCents > 0 ? parsed.totalCents : null);
      setReceiptTipCents(parsed.tipCents > 0 ? parsed.tipCents : 0);
      setParseWarning(parsed.warning ?? null);
      setStage("edit");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to read receipt");
      setStage("upload");
    }
  }

  function updateItem(id: string, patch: Partial<BillItem>) {
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, ...patch } : it)),
    );
  }
  function replaceItem(next: BillItem) {
    setItems((prev) => prev.map((it) => (it.id === next.id ? next : it)));
  }
  function deleteItem(id: string) {
    setItems((prev) => prev.filter((x) => x.id !== id));
  }
  function removeItem(id: string) {
    const it = items.find((x) => x.id === id);
    const label = it?.name.trim() ? `"${it.name.trim()}"` : "this item";
    if (!confirm(`Delete ${label}?`)) return;
    deleteItem(id);
  }
  function updateDiscount(index: number, patch: Partial<Discount>) {
    setDiscounts((prev) =>
      prev.map((d, i) => (i === index ? { ...d, ...patch } : d)),
    );
  }
  function addItem() {
    setItems((prev) => [
      ...prev,
      { id: makeId(), name: "", priceCents: 0, quantity: 1 },
    ]);
  }
  function setTipPercent(pct: number) {
    setTipCents(Math.round((subtotalCents * pct) / 100));
  }
  function setTaxPercent(pct: number) {
    setTaxCents(Math.round((subtotalCents * pct) / 100));
  }
  const taxPercent =
    subtotalCents > 0 ? (taxCents / subtotalCents) * 100 : 0;

  const paymentMethods: PaymentMethods = useMemo(() => {
    const m: PaymentMethods = {};
    if (venmo.trim()) m.venmo = venmo.trim().replace(/^@/, "");
    if (cashapp.trim()) m.cashapp = cashapp.trim().replace(/^\$/, "");
    if (zellePhone.trim()) m.zellePhone = zellePhone.trim();
    return m;
  }, [venmo, cashapp, zellePhone]);

  const hasPayment = !!(paymentMethods.venmo || paymentMethods.cashapp || paymentMethods.zellePhone);
  const hasUnnamedAddOn = items.some((it) =>
    it.modifiers?.some((m) => m.priceCents !== 0 && !m.name.trim()),
  );
  // NB: we intentionally don't include `stage === "edit"` here — using the
  // state value inside a `const` assignment would narrow `stage` in the rest
  // of the function body, which confuses the JSX checks below.
  const canSave =
    items.length > 0 &&
    items.every((it) => it.name.trim() && it.priceCents > 0) &&
    !hasUnnamedAddOn &&
    hasPayment;
  // First unmet condition, in the order a user would fix them.
  const saveBlocker = !canSave
    ? items.length === 0
      ? "Add at least one item."
      : items.some((it) => !it.name.trim())
        ? "Every item needs a name."
        : items.some((it) => it.priceCents <= 0)
          ? "Every item needs a price."
          : hasUnnamedAddOn
            ? "Every add-on needs a name."
            : !hasPayment
              ? "Add at least one way to get paid — Venmo, Cash App or Zelle."
              : null
    : null;

  async function save(billTitle: string) {
    if (!user) return;
    setError(null);
    setStage("saving");
    try {
      // Back-fill the profile so next time we don't have to retype.
      if (hasPayment) {
        await upsertProfile(user.uid, {
          displayName: user.displayName ?? profile?.displayName ?? "",
          email: user.email ?? profile?.email ?? undefined,
          photoURL: user.photoURL ?? profile?.photoURL ?? undefined,
          venmo: profile?.venmo || paymentMethods.venmo,
          cashapp: profile?.cashapp || paymentMethods.cashapp,
          zellePhone: profile?.zellePhone || paymentMethods.zellePhone,
        });
      }

      const billId = newBillId();
      const bill: Bill = {
        id: billId,
        creatorId: user.uid,
        creatorName: user.displayName ?? profile?.displayName ?? undefined,
        creatorPhotoURL: user.photoURL ?? profile?.photoURL ?? undefined,
        createdAt: Date.now(),
        title: billTitle,
        // Drop add-ons left at $0; they don't change the price.
        items: items.map((it) =>
          priceItem(
            it,
            basePriceCents(it),
            it.modifiers?.filter((m) => m.priceCents !== 0),
          ),
        ),
        subtotalCents,
        taxCents,
        tipCents,
        ...(discountCents > 0
          ? {
              discountCents,
              discounts: discounts
                .filter((d) => d.priceCents > 0)
                .map((d) => ({ ...d, name: d.name.trim() || "Discount" })),
            }
          : {}),
        totalCents,
        paymentMethods,
      };

      // Firestore rejects `undefined`, so strip missing optionals.
      if (!bill.creatorName) delete bill.creatorName;
      if (!bill.creatorPhotoURL) delete bill.creatorPhotoURL;

      await createBill(bill);
      router.replace(`/${billId}?owner=1`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save bill");
      setStage("edit");
    }
  }

  return (
    <main>
      <Header />
      <section className="mx-auto max-w-xl px-4 py-10">
        <h1 className="font-display text-3xl font-bold">New receipt</h1>

        {stage === "upload" && (
          <div className="mt-6 card flex min-h-[18rem] flex-col justify-center p-8 text-center">
            <p className="text-[color:var(--muted)]">
              Snap a photo of your receipt and we'll read every line item.
            </p>
            <input
              ref={cameraRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void handleFilePicked(f);
              }}
            />
            <input
              ref={libraryRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void handleFilePicked(f);
              }}
            />
            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
              <button
                type="button"
                onClick={() => cameraRef.current?.click()}
                className="btn btn-primary"
              >
                Take photo
              </button>
              <button
                type="button"
                onClick={() => libraryRef.current?.click()}
                className="btn"
              >
                Choose photo
              </button>
            </div>
            {error && <p className="mt-4 text-sm text-red-500">{error}</p>}
          </div>
        )}

        {stage === "parsing" && (
          <div className="mt-6 card flex min-h-[18rem] flex-col justify-center p-8 text-center">
            <p className="font-display text-xl">Reading your receipt…</p>
            <p className="mt-2 text-sm text-[color:var(--muted)]">
              This usually takes a few seconds.
            </p>
            <div className="mt-6">
              <ParseProgress />
            </div>
            {/* Ad shown while Gemini processes the receipt */}
            <AdSlot
              slot={process.env.NEXT_PUBLIC_AD_SLOT_PARSING ?? ""}
              format="auto"
              className="mt-6"
            />
          </div>
        )}

        {(stage === "edit" || stage === "saving") && (
          <div className="mt-6 space-y-5">
            <div className="flex items-end gap-3">
              <label className="block min-w-0 flex-1">
                <span className="text-sm font-medium">Title</span>
                <input
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setTitleConfirmed(true);
                  }}
                  maxLength={80}
                  placeholder="Dinner at Lucali"
                  className="mt-1"
                />
              </label>
              {photoUrl && (
                <button
                  type="button"
                  onClick={() => setPhotoOpen(true)}
                  aria-label="View receipt photo"
                  className="shrink-0 overflow-hidden rounded-xl border border-[color:var(--border)]"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photoUrl}
                    alt="Your receipt"
                    className="h-[72px] w-[54px] object-cover"
                  />
                </button>
              )}
            </div>

            {parseWarning && (
              <div className="card flex items-start gap-3 !border-[color:var(--color-accent)] p-3 text-sm">
                <div>
                  <span>{parseWarning}</span>
                  <button
                    type="button"
                    onClick={() => setParseWarning(null)}
                    className="ml-2 underline opacity-70 hover:opacity-100"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            <div className="card p-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg font-bold">Items</h2>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={addItem}
                >
                  + Add
                </button>
              </div>
              {/* Column headers — desktop only; on mobile each field is
                  labelled inline within its own swipeable card. */}
              <div className="mt-3 hidden grid-cols-[1fr_90px_60px_auto] gap-2 px-1 pb-1 text-xs font-medium text-[color:var(--muted)] sm:grid">
                <span>Item name</span>
                <span className="text-right">Price</span>
                <span className="text-center">Qty</span>
                <span aria-hidden />
              </div>

              <div className="mt-1 space-y-2">
                {items.map((it) => (
                  <div key={it.id}>
                    {/* Desktop: single-row grid with an explicit delete button. */}
                    <div className="hidden grid-cols-[1fr_90px_60px_auto] gap-2 sm:grid">
                      <input
                        value={it.name}
                        onChange={(e) =>
                          updateItem(it.id, { name: e.target.value })
                        }
                        placeholder="Item name"
                      />
                      <CentsInput
                        cents={basePriceCents(it)}
                        onChange={(c) =>
                          replaceItem(priceItem(it, c, it.modifiers))
                        }
                      />
                      <QuantityInput
                        value={it.quantity}
                        onChange={(q) => updateItem(it.id, { quantity: q })}
                      />
                      <button
                        type="button"
                        aria-label="Delete row"
                        className="btn btn-ghost !px-3"
                        onClick={() => removeItem(it.id)}
                      >
                        ×
                      </button>
                    </div>
                    <div className="hidden sm:block">
                      <ModifierEditor item={it} onChange={replaceItem} />
                    </div>

                    {/* Mobile: stacked, labelled fields. Swipe left to remove. */}
                    <div className="sm:hidden">
                      <SwipeToDelete
                        onDelete={() => deleteItem(it.id)}
                        confirmMessage={`Delete ${
                          it.name.trim() ? `"${it.name.trim()}"` : "this item"
                        }?`}
                      >
                        <div className="card space-y-2 p-3">
                          <input
                            value={it.name}
                            onChange={(e) =>
                              updateItem(it.id, { name: e.target.value })
                            }
                            placeholder="Item name"
                          />
                          <div className="grid grid-cols-2 gap-2">
                            <label className="flex flex-col gap-1">
                              <span className="text-xs text-[color:var(--muted)]">
                                Price
                              </span>
                              <CentsInput
                                cents={basePriceCents(it)}
                                onChange={(c) =>
                                  replaceItem(priceItem(it, c, it.modifiers))
                                }
                              />
                            </label>
                            <label className="flex flex-col gap-1">
                              <span className="text-xs text-[color:var(--muted)]">
                                Quantity
                              </span>
                              <QuantityInput
                                value={it.quantity}
                                onChange={(q) =>
                                  updateItem(it.id, { quantity: q })
                                }
                              />
                            </label>
                          </div>
                          <ModifierEditor item={it} onChange={replaceItem} />
                        </div>
                      </SwipeToDelete>
                    </div>
                  </div>
                ))}
              </div>

              {discounts.map((d, i) => (
                <div
                  key={i}
                  className="mt-2 grid grid-cols-[1fr_90px_60px_auto] items-center gap-2"
                >
                  <input
                    value={d.name}
                    onChange={(e) => updateDiscount(i, { name: e.target.value })}
                    placeholder="Discount"
                    aria-label="Discount name"
                    className="discount-text"
                  />
                  <div className="relative">
                    <span className="discount-text pointer-events-none absolute left-3 top-1/2 -translate-y-1/2">
                      −
                    </span>
                    <CentsInput
                      cents={d.priceCents}
                      onChange={(c) => updateDiscount(i, { priceCents: c })}
                      className="discount-text"
                    />
                  </div>
                  <span className="text-center">
                    <DiscountTag />
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${d.name || "discount"}`}
                    className="btn btn-ghost !px-3"
                    onClick={() =>
                      setDiscounts((prev) => prev.filter((_, x) => x !== i))
                    }
                  >
                    ×
                  </button>
                </div>
              ))}

              {/* Hint so the swipe affordance is discoverable on touch. */}
              <p className="mt-2 text-center text-xs text-[color:var(--muted)] sm:hidden">
                Swipe a row left to remove it
              </p>

              <div className="receipt-divider my-4" />

              <div className="grid grid-cols-2 gap-4">
                <label className="block">
                  <div className="flex items-baseline justify-between">
                    <span className="text-sm">Tax</span>
                    <span className="text-xs tabular-nums text-[color:var(--muted)]">
                      {taxPercent.toFixed(1)}%
                    </span>
                  </div>
                  <CentsInput
                    cents={taxCents}
                    onChange={setTaxCents}
                    className="mt-1"
                  />
                  <input
                    type="range"
                    min={0}
                    max={15}
                    step={0.1}
                    value={Math.min(15, taxPercent)}
                    onChange={(e) => setTaxPercent(Number(e.target.value))}
                    aria-label="Tax percentage"
                    className="mt-2 w-full"
                  />
                </label>
                <label className="block">
                  <div className="flex items-baseline justify-between">
                    <span className="text-sm">Tip</span>
                    <span className="text-xs tabular-nums text-[color:var(--muted)]">
                      {subtotalCents > 0
                        ? `${((tipCents / subtotalCents) * 100).toFixed(1)}%`
                        : ""}
                    </span>
                  </div>
                  <CentsInput
                    cents={tipCents}
                    onChange={setTipCents}
                    className="mt-1"
                  />
                  <div className="mt-2 flex gap-2">
                    {[15, 18, 20].map((pct) => (
                      <button
                        type="button"
                        key={pct}
                        onClick={() => setTipPercent(pct)}
                        className="btn btn-ghost !py-1 !px-3 text-xs"
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </label>
              </div>

              <div className="mt-4 flex items-center justify-between text-base font-semibold">
                <span>Total</span>
                <span className="tabular-nums">
                  {centsToDisplay(totalCents)}
                </span>
              </div>
              {receiptTotalCents !== null &&
                Math.abs(receiptTotalCents - (subtotalCents - discountCents + taxCents + receiptTipCents)) > 1 && (
                  <p className="mt-1 text-right text-xs text-[color:var(--muted)]">
                    Receipt says {centsToDisplay(receiptTotalCents)}{receiptTipCents > 0 ? " incl. its printed tip" : " before tip"}
                    {" · "}
                    <button
                      type="button"
                      onClick={() => setPhotoOpen(true)}
                      className="underline"
                    >
                      check the photo
                    </button>
                  </p>
                )}
            </div>

            <div className="card space-y-3 p-4">
              <h2 className="font-display text-lg font-bold">
                How friends pay you
              </h2>
              <p className="text-xs text-[color:var(--muted)]">
                Pulled from your account. Fill in any blanks and we'll save
                them for next time.
              </p>
              <label className="block">
                <span className="text-sm">Venmo</span>
                <input
                  value={venmo}
                  onChange={(e) => setVenmo(e.target.value)}
                  placeholder="@janedoe"
                  className="mt-1"
                />
              </label>
              <label className="block">
                <span className="text-sm">Cash App</span>
                <input
                  value={cashapp}
                  onChange={(e) => setCashapp(e.target.value)}
                  placeholder="$janedoe"
                  className="mt-1"
                />
              </label>
              <label className="block">
                <span className="text-sm">Phone (Zelle only)</span>
                <input
                  type="tel"
                  inputMode="tel"
                  value={zellePhone}
                  onChange={(e) => setZellePhone(e.target.value)}
                  placeholder="+1 555 123 4567"
                  className="mt-1"
                />
              </label>
            </div>

            {error && <p className="text-sm text-red-500">{error}</p>}

            <button
              type="button"
              onClick={() => {
                if (titleConfirmed && title.trim()) void save(title.trim());
                else setNamePromptOpen(true);
              }}
              disabled={!canSave || stage === "saving"}
              className="btn btn-primary w-full"
            >
              {stage === "saving" ? "Saving…" : "Create & get share link"}
            </button>
            {saveBlocker && (
              <p className="text-center text-xs text-[color:var(--muted)]">
                {saveBlocker}
              </p>
            )}
          </div>
        )}
      </section>

      {namePromptOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Name your bill"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="card w-full max-w-sm p-5">
            <NameBillForm
              initialName={title}
              submitLabel="Create link"
              onCancel={() => setNamePromptOpen(false)}
              onSubmit={(name) => {
                setTitle(name);
                setTitleConfirmed(true);
                setNamePromptOpen(false);
                void save(name);
              }}
            />
          </div>
        </div>
      )}

      {photoOpen && photoUrl && (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4"
          onClick={() => setPhotoOpen(false)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={photoUrl}
            alt="Your receipt"
            className="max-h-full max-w-full rounded-lg object-contain"
          />
          <button
            type="button"
            onClick={() => setPhotoOpen(false)}
            aria-label="Close"
            className="btn absolute right-4 top-4 !px-3"
          >
            ✕
          </button>
        </div>
      )}
      <Footer />
    </main>
  );
}
