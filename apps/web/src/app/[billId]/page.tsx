"use client";

import { use, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { Bill, Claim } from "@owez/shared";
import {
  buildPayLinks,
  claimerOwes,
  groupClaimsByUnit,
  initialsFromName,
  unitsForItem,
} from "@owez/shared";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { AdSlot } from "@/components/AdSlot";
import { ReceiptItemCard } from "@/components/ReceiptItemCard";
import { NameBillForm } from "@/components/NameBillForm";
import { ItemDetailSheet } from "@/components/ItemDetailSheet";
import { useAuth } from "@/lib/auth";
import {
  claimItemUnit,
  deleteClaimDoc,
  updateBillTitle,
  updateClaimDoc,
  subscribeToBill,
  subscribeToClaims,
} from "@/lib/bills";
import { centsToDisplay } from "@/lib/format";

/**
 * Public claim page. Friends open this from the shared link.
 *
 * Flow:
 *   1. On mount: sign in anonymously (gives the friend a Firebase uid so
 *      claim writes pass the rules).
 *   2. Subscribe to the bill and its claims subcollection in realtime.
 *   3. Viewer types their name in the sticky bottom bar.
 *   4. Tap an item to claim one portion of the next available unit.
 *   5. Long-press to open the detail sheet and split / remove claims.
 *   6. Pay buttons at the bottom deep-link into Venmo / Cash App / Zelle.
 */
export default function PublicBillPage({
  params,
}: {
  params: Promise<{ billId: string }>;
}) {
  const { billId } = use(params);
  const search = useSearchParams();
  const isOwnerView = search.get("owner") === "1";

  const { user, profile, loading: authLoading, signInAnon } = useAuth();

  const [bill, setBill] = useState<Bill | null | undefined>(undefined); // undefined = loading
  const [claims, setClaims] = useState<Claim[]>([]);
  const [myName, setMyName] = useState("");
  const [detail, setDetail] = useState<{
    itemId: string;
    unitIndex: number;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const nameBarRef = useRef<HTMLDivElement | null>(null);

  // Ensure we have a uid before writing any claims — but only after Firebase
  // has finished restoring any persisted session. Signing in anonymously
  // while `user` is still null-because-loading replaced the creator's Google
  // session with an anonymous one whenever they reloaded their own bill.
  useEffect(() => {
    if (!authLoading && !user) void signInAnon();
  }, [authLoading, user, signInAnon]);

  // Real-time subscriptions.
  useEffect(() => {
    const u1 = subscribeToBill(billId, setBill);
    const u2 = subscribeToClaims(billId, setClaims);
    return () => {
      u1();
      u2();
    };
  }, [billId]);

  // Dynamic page title: "Pay {first name} back for {Receipt Name}"
  useEffect(() => {
    if (!bill) return;
    const firstName = bill.creatorName?.split(/\s+/)[0];
    const receiptName = bill.title || "a Receipt";
    document.title = firstName
      ? `Pay ${firstName} back for ${receiptName}`
      : `Pay back for ${receiptName}`;
  }, [bill]);

  // Restore saved name from localStorage, or prefer the signed-in profile.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = localStorage.getItem("owez-guest-name") ?? "";
    if (saved) setMyName(saved);
  }, []);
  // Signed-in users shouldn't have to type a name. Prefer the profile's
  // display name, then the auth provider's (Apple often returns none), then
  // the bill's own creatorName when the viewer is its creator, then the
  // email's local part. Anonymous friends still type theirs.
  useEffect(() => {
    if (myName.trim()) return;
    if (!user || user.isAnonymous) return;
    const fallback =
      profile?.displayName?.trim() ||
      user.displayName?.trim() ||
      (bill && bill.creatorId === user.uid ? bill.creatorName?.trim() : "") ||
      user.email?.split("@")[0] ||
      "";
    if (fallback) setMyName(fallback);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.displayName, user, bill?.creatorName]);

  function saveMyName(name: string) {
    setMyName(name);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("owez-guest-name", name);
      } catch {
        // ignored
      }
    }
  }

  function focusName() {
    nameInputRef.current?.focus();
    nameInputRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
    // Pulse the name bar green
    const bar = nameBarRef.current;
    if (bar) {
      bar.classList.remove("pulse");
      void bar.offsetWidth; // force reflow to restart animation
      bar.classList.add("pulse");
    }
  }

  function flashToast(msg: string, ms = 2000) {
    setToast(msg);
    setTimeout(() => setToast(null), ms);
  }

  const unitMap = useMemo(
    () => (bill ? groupClaimsByUnit(bill.items, claims) : new Map()),
    [bill, claims],
  );

  const myTotals = useMemo(() => {
    if (!bill || !user) return null;
    return claimerOwes(bill, claims, user.uid);
  }, [bill, claims, user]);

  const hasClaims = !!user && claims.some((c) => c.claimerId === user.uid);

  async function quickClaim(itemId: string, unitIndex: number) {
    if (!bill || !user) return;
    if (!myName.trim()) {
      focusName();
      return;
    }
    // Match the unit's existing split so we claim one portion of it rather
    // than overwriting with splitInto=1.
    const unit = unitMap.get(`${itemId}:${unitIndex}`);
    const splitInto = unit && unit.splitInto > 1 ? unit.splitInto : 1;
    try {
      await claimItemUnit(bill.id, {
        itemId,
        unitIndex,
        portions: 1,
        splitInto,
        claimerId: user.uid,
        name: myName.trim(),
        initials: initialsFromName(myName),
        photoURL: user.photoURL ?? profile?.photoURL ?? undefined,
      }, claims);
    } catch (e) {
      flashToast(e instanceof Error ? e.message : "Could not claim", 2600);
    }
  }

  async function detailClaim(args: {
    unitIndex: number;
    portions: number;
    splitInto: number;
    duplicate?: boolean;
  }) {
    if (!bill || !user || !detail) return;
    if (!myName.trim()) {
      focusName();
      throw new Error("Enter your name first");
    }
    // Duplicate claims always create a fresh doc — they're independent
    // charges, not updates. Regular claims update the user's existing claim
    // on this unit if one exists.
    const existing = args.duplicate
      ? undefined
      : claims.find(
          (c) =>
            c.itemId === detail.itemId &&
            c.unitIndex === args.unitIndex &&
            c.claimerId === user.uid &&
            !c.duplicate,
        );
    if (existing) {
      await updateClaimDoc(bill.id, existing.id, {
        portions: args.portions,
        splitInto: args.splitInto,
      });
    } else {
      await claimItemUnit(bill.id, {
        itemId: detail.itemId,
        unitIndex: args.unitIndex,
        portions: args.portions,
        splitInto: args.splitInto,
        claimerId: user.uid,
        name: myName.trim(),
        initials: initialsFromName(myName),
        photoURL: user.photoURL ?? profile?.photoURL ?? undefined,
        duplicate: args.duplicate,
      }, claims);
    }
  }

  async function unclaim(claimId: string) {
    if (!bill) return;
    try {
      await deleteClaimDoc(bill.id, claimId);
    } catch (e) {
      flashToast(e instanceof Error ? e.message : "Could not remove", 2600);
    }
  }

  if (bill === undefined) {
    return (
      <main>
        <Header />
        <section
          className="mx-auto w-full max-w-2xl px-4 pt-6"
          aria-busy="true"
          aria-label="Loading bill"
        >
          <div className="animate-pulse">
            <div className="h-3 w-32 rounded bg-[color:var(--border)]" />
            <div className="mt-3 h-8 w-2/3 rounded bg-[color:var(--border)]" />
            <div className="mt-4 h-3 w-full max-w-md rounded bg-[color:var(--border)]" />
            <div className="mt-6 grid gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="card p-4">
                  <div className="h-4 w-1/2 rounded bg-[color:var(--border)]" />
                  <div className="mt-2 h-3 w-16 rounded bg-[color:var(--border)]" />
                  <div className="mt-3 h-8" />
                </div>
              ))}
            </div>
          </div>
        </section>
        <Footer />
      </main>
    );
  }
  if (bill === null) {
    return (
      <main>
        <Header />
        <div className="mx-auto max-w-2xl px-4 py-20 text-center">
          <h1 className="font-display text-3xl font-bold">Bill not found</h1>
          <p className="mt-3 text-sm text-[color:var(--muted)]">
            Double-check the link, or ask whoever sent it to re-share.
          </p>
        </div>
        <Footer />
      </main>
    );
  }

  const shareUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/${bill.id}`
      : "";
  const creatorFirstName = bill.creatorName?.split(/\s+/)[0];
  const shareTitle = creatorFirstName
    ? `Pay ${creatorFirstName} back for ${bill.title || "a receipt"}`
    : `Pay back for ${bill.title || "a receipt"}`;
  // Bills saved before names were required: get one before showing the link.
  const needsName = !bill.title && user?.uid === bill.creatorId;
  const canNativeShare =
    typeof navigator !== "undefined" && typeof navigator.share === "function";

  async function nameBill(title: string) {
    if (!bill) return;
    try {
      await updateBillTitle(bill.id, title);
    } catch (e) {
      flashToast(e instanceof Error ? e.message : "Could not save the name", 2600);
    }
  }

  async function copyShareUrl() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      flashToast("Copied!", 1500);
    } catch {
      flashToast("Copy failed, select and copy manually");
    }
  }

  async function nativeShare() {
    try {
      await navigator.share({ title: shareTitle, url: shareUrl });
    } catch (e) {
      // AbortError = user dismissed the share sheet; anything else, fall
      // back to the clipboard so they still get the link.
      if (e instanceof Error && e.name === "AbortError") return;
      await copyShareUrl();
    }
  }

  const detailItem = detail
    ? bill.items.find((it) => it.id === detail.itemId)
    : null;
  const detailUnits = detailItem ? unitsForItem(detailItem, claims) : [];

  const payLinks = myTotals
    ? buildPayLinks({
        methods: bill.paymentMethods,
        amountCents: myTotals.totalCents,
        note: bill.title ? `Owez - ${bill.title}` : "Owez bill",
        creatorName: bill.creatorName,
      })
    : [];

  return (
    <main className={hasClaims ? "pb-56" : "pb-40"}>
      <Header />

      <section className="mx-auto max-w-2xl px-4 pt-6">
        {isOwnerView && needsName && (
          <div className="card mb-5 p-4">
            <NameBillForm submitLabel="Get share link" onSubmit={nameBill} />
          </div>
        )}
        {isOwnerView && !needsName && (
          <div className="card mb-5 p-4">
            <div className="text-xs font-medium uppercase tracking-wider text-[color:var(--muted)]">
              Share this link
            </div>
            <div className="mt-2 flex items-center gap-2">
              <input
                readOnly
                value={shareUrl}
                onFocus={(e) => e.currentTarget.select()}
              />
              {canNativeShare && (
                <button
                  type="button"
                  className="btn btn-primary whitespace-nowrap"
                  onClick={() => void nativeShare()}
                >
                  Share
                </button>
              )}
              <button
                type="button"
                className={
                  "whitespace-nowrap " + (canNativeShare ? "btn" : "btn btn-primary")
                }
                onClick={() => void copyShareUrl()}
              >
                Copy
              </button>
            </div>
            <p className="mt-2 text-xs text-[color:var(--muted)]">
              Anyone with this link can claim items. No account needed.
            </p>
          </div>
        )}

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-[0.2em] text-[color:var(--muted)]">
              {bill.creatorName ? `${bill.creatorName} is collecting` : "Bill"}
            </p>
            <h1 className="mt-1 font-display text-3xl font-bold leading-tight">
              {bill.title ?? "Split the bill"}
            </h1>
          </div>
        </div>

        <p className="mt-3 text-sm text-[color:var(--muted)]">
          Tap an item to claim it. Long-press to split a single item between
          multiple people.
        </p>

        {/* Small banner ad for visitors */}
        <AdSlot
          slot={process.env.NEXT_PUBLIC_AD_SLOT_CLAIM_BANNER ?? ""}
          format="fluid"
          className="mt-4"
        />

        {!myName.trim() && (
          <div className="card mt-6 !border-[color:var(--color-accent)] p-3 text-center text-sm">
            Enter your name below to start claiming items
          </div>
        )}

        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
        <div
          className={"mt-6 grid gap-3 transition-opacity" + (myName.trim() ? "" : " opacity-40")}
          onClick={myName.trim() ? undefined : () => focusName()}
        >
          {bill.items.map((item) => {
            const units = Array.from({ length: item.quantity }, (_, u) =>
              unitMap.get(`${item.id}:${u}`) ?? {
                itemId: item.id,
                unitIndex: u,
                splitInto: 1,
                portionsClaimed: 0,
                claims: [],
              },
            );
            return (
              <ReceiptItemCard
                key={item.id}
                item={item}
                units={units}
                myName={myName}
                myClaimerId={user?.uid ?? ""}
                myPhotoURL={
                  user && !user.isAnonymous
                    ? user.photoURL ?? profile?.photoURL ?? undefined
                    : undefined
                }
                onQuickClaim={(unitIndex) => void quickClaim(item.id, unitIndex)}
                onOpenDetail={(unitIndex) =>
                  setDetail({ itemId: item.id, unitIndex })
                }
                onUnclaim={(claimId) => void unclaim(claimId)}
              />
            );
          })}
        </div>

        {(bill.taxCents > 0 ||
          bill.tipCents > 0 ||
          (bill.discountCents ?? 0) > 0) && (
          <div className="card mt-6 p-4 text-sm">
            {(bill.discountCents ?? 0) > 0 && (
              <div className="flex justify-between">
                <span className="text-[color:var(--muted)]">
                  Discount (split by share)
                </span>
                <span className="tabular-nums">
                  -{centsToDisplay(bill.discountCents ?? 0)}
                </span>
              </div>
            )}
            {bill.taxCents > 0 && (
              <div className="flex justify-between">
                <span className="text-[color:var(--muted)]">
                  Tax (split by share)
                </span>
                <span className="tabular-nums">
                  {centsToDisplay(bill.taxCents)}
                </span>
              </div>
            )}
            {bill.tipCents > 0 && (
              <div className="flex justify-between">
                <span className="text-[color:var(--muted)]">
                  Tip (split by share)
                </span>
                <span className="tabular-nums">
                  {centsToDisplay(bill.tipCents)}
                </span>
              </div>
            )}
            <div className="receipt-divider my-3" />
            <div className="flex justify-between font-semibold">
              <span>Bill total</span>
              <span className="tabular-nums">
                {centsToDisplay(bill.totalCents)}
              </span>
            </div>
          </div>
        )}

      </section>

      {detail && detailItem && (
        <ItemDetailSheet
          open
          onClose={() => setDetail(null)}
          item={detailItem}
          units={detailUnits}
          initialUnitIndex={detail.unitIndex}
          myName={myName}
          myClaimerId={user?.uid ?? ""}
          isOwner={!!user && user.uid === bill.creatorId}
          onClaim={detailClaim}
          onUnclaim={unclaim}
        />
      )}

      {/* Sticky bottom bar: name input until they claim, then total + pay */}
      {hasClaims && myTotals ? (
        <div className="sticky-name-bar">
          <div className="mx-auto max-w-2xl">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-display text-lg font-bold">Your total</div>
                {(myTotals.taxCents > 0 || myTotals.tipCents > 0) && (
                  <div className="text-xs text-[color:var(--muted)]">
                    includes{" "}
                    {centsToDisplay(myTotals.taxCents + myTotals.tipCents)} tax
                    + tip
                  </div>
                )}
              </div>
              <div className="font-display text-2xl font-bold tabular-nums">
                {centsToDisplay(myTotals.totalCents)}
              </div>
            </div>
            {myTotals.totalCents > 0 && payLinks.length > 0 && (
              <div className="mt-3 flex gap-2">
                {payLinks.map((link) => (
                  <a
                    key={link.kind}
                    href={link.url}
                    target="_blank"
                    rel="noopener"
                    className="btn btn-primary flex-1 text-center"
                  >
                    {link.label}
                  </a>
                ))}
              </div>
            )}
            {myTotals.totalCents > 0 && payLinks.length === 0 && (
              <p className="mt-2 text-xs text-[color:var(--muted)]">
                The creator hasn't set up any payment methods yet.
              </p>
            )}
          </div>
        </div>
      ) : (
        <div ref={nameBarRef} className="sticky-name-bar">
          <div className="mx-auto max-w-2xl">
            <label className="text-xs font-medium text-[color:var(--muted)]">
              Your name
            </label>
            <input
              ref={nameInputRef}
              value={myName}
              onChange={(e) => saveMyName(e.target.value)}
              placeholder="Type your name to start claiming"
              maxLength={80}
              className="mt-1"
            />
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed left-1/2 top-16 z-50 -translate-x-1/2 rounded-full bg-black px-4 py-2 text-sm text-white shadow">
          {toast}
        </div>
      )}

      <Footer />
    </main>
  );
}
