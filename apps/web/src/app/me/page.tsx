"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Bill, Tab } from "@owez/shared";
import { totalClaimedCents } from "@owez/shared";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { SignInGate } from "@/components/SignInGate";
import { useAuth } from "@/lib/auth";
import { deleteBill, getClaimsOnce, subscribeToMyBills, subscribeToMyTabs } from "@/lib/bills";
import { centsToDisplay } from "@/lib/format";
import { SwipeToDelete } from "@/components/SwipeToDelete";

/**
 * Creator dashboard — lists single receipts and tabs the signed-in user has
 * created. Standalone receipts and tabs (multi-receipt groups for a night out
 * or a trip) are shown on separate views.
 */
export default function MyDashboardPage() {
  return (
    <SignInGate>
      <MyDashboardInner />
    </SignInGate>
  );
}

/** How long to show placeholders before offering a retry. */
const SLOW_LOAD_MS = 10_000;

function MyDashboardInner() {
  const { user } = useAuth();
  const [view, setView] = useState<"receipts" | "tabs">("receipts");
  const [bills, setBills] = useState<Bill[] | null>(null);
  /** Cents claimed per bill id. Missing while loading, null if it failed. */
  const [claimed, setClaimed] = useState<Record<string, number | null>>({});
  const [tabs, setTabs] = useState<Tab[] | null>(null);
  const [billsFailed, setBillsFailed] = useState(false);
  const [tabsFailed, setTabsFailed] = useState(false);

  // Subscribe to user's bills (including those on tabs)
  useEffect(() => {
    if (!user) return;
    const unsub = subscribeToMyBills(
      user.uid,
      setBills,
      (e) => {
        console.error("Couldn't load receipts:", e);
        setBillsFailed(true);
      },
    );
    return unsub;
  }, [user]);

  // Subscribe to user's tabs
  useEffect(() => {
    if (!user) return;
    const unsub = subscribeToMyTabs(
      user.uid,
      setTabs,
      (e) => {
        console.error("Couldn't load tabs:", e);
        setTabsFailed(true);
      },
    );
    return unsub;
  }, [user]);

  // Filter bills to show only standalone (non-tab) bills on the Receipts view.
  // Memoized on `bills` — a fresh array every render here used to re-trigger
  // the effect below on every render, which re-fetched claims and set state
  // in a loop ("Maximum update depth exceeded").
  const standaloneBills = useMemo(
    () => (bills ? bills.filter((b) => !b.tabId) : null),
    [bills],
  );

  // Add up claims for standalone bills. Each bill settles on its own, so one
  // slow or failed request never holds back the list. Runs only when the bill
  // list itself changes (new/deleted/edited bill), not on every render.
  useEffect(() => {
    if (!standaloneBills) return;
    let cancelled = false;
    for (const bill of standaloneBills) {
      getClaimsOnce(bill.id)
        .then((claims) => totalClaimedCents(bill, claims))
        .catch((e: unknown) => {
          console.error(`Couldn't load claims for bill ${bill.id}:`, e);
          return null;
        })
        .then((cents) => {
          if (!cancelled) setClaimed((prev) => ({ ...prev, [bill.id]: cents }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [standaloneBills]);

  const claimedCents = standaloneBills?.map((b) => claimed[b.id]) ?? [];
  const totalRecoupedCents = claimedCents.reduce<number>(
    (sum, c) => sum + (c ?? 0),
    0,
  );
  const totalReady =
    standaloneBills !== null && claimedCents.every((c) => c !== undefined);

  return (
    <main>
      <Header />
      <section className="mx-auto max-w-3xl px-4 py-10">
        {/* Tab buttons */}
        <div className="flex items-center justify-between gap-6 mb-8 border-b border-[color:var(--border)]">
          <div className="flex gap-8">
            <button
              type="button"
              onClick={() => setView("receipts")}
              className={`pb-3 font-semibold transition-colors ${
                view === "receipts"
                  ? "border-b-2 border-[color:var(--color-accent)] text-[color:var(--fg)]"
                  : "text-[color:var(--muted)] hover:text-[color:var(--fg)]"
              }`}
            >
              Your Receipts
            </button>
            <button
              type="button"
              onClick={() => setView("tabs")}
              className={`pb-3 font-semibold transition-colors ${
                view === "tabs"
                  ? "border-b-2 border-[color:var(--color-accent)] text-[color:var(--fg)]"
                  : "text-[color:var(--muted)] hover:text-[color:var(--fg)]"
              }`}
            >
              Your Tabs
            </button>
          </div>
        </div>

        {/* Receipts view */}
        {view === "receipts" && (
          <>
            <div className="flex items-center justify-between gap-4 mb-8">
              <div className="min-w-0 flex-1">
                <p className="text-sm text-[color:var(--muted)]">
                  Snap a receipt and share the link. Friends pick their items
                  and pay you back.
                </p>
                <p className="mt-1 text-sm">
                  Total recouped:{" "}
                  <span className="font-semibold">
                    {totalReady ? centsToDisplay(totalRecoupedCents) : "…"}
                    {claimedCents.includes(null) && "+"}
                  </span>
                </p>
              </div>
              <Link
                href="/new"
                className="btn btn-primary shrink-0 whitespace-nowrap"
              >
                + New receipt
              </Link>
            </div>

            <div className="space-y-3">
              {!standaloneBills && <ListPlaceholder failed={billsFailed} />}
              {standaloneBills?.length === 0 && (
                <div className="card p-8 text-center">
                  <p className="text-[color:var(--muted)]">No receipts yet.</p>
                  <Link
                    href="/new"
                    className="btn btn-primary mt-4 inline-flex"
                  >
                    Snap your first receipt
                  </Link>
                </div>
              )}
              {standaloneBills?.map((bill) => (
                <SwipeToDelete
                  key={bill.id}
                  onDelete={() => void deleteBill(bill.id)}
                  confirmMessage="Delete this receipt? This can't be undone."
                >
                  <div className="group card flex items-center p-4 hover:border-[color:var(--color-accent)]">
                    <Link
                      href={`/${bill.id}?owner=1`}
                      className="flex min-w-0 flex-1 items-center justify-between"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold">
                          {bill.title || "Untitled"}
                        </div>
                        <div className="text-xs text-[color:var(--muted)]">
                          {formatDate(bill.createdAt)} · {bill.items.length} item
                          {bill.items.length === 1 ? "" : "s"}
                        </div>
                      </div>
                    </Link>
                    <div className="ml-auto flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="Delete receipt"
                        className="hidden shrink-0 rounded-lg p-2 text-[color:var(--muted)] hover:text-red-500 group-hover:block"
                        onClick={() => {
                          if (confirm("Delete this receipt? This can't be undone.")) {
                            void deleteBill(bill.id);
                          }
                        }}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                          <path d="M2 4h12M5.3 4V2.7a1 1 0 0 1 1-1h3.4a1 1 0 0 1 1 1V4M6.5 7v4.5M9.5 7v4.5M3.5 4l.7 9a1.5 1.5 0 0 0 1.5 1.3h4.6a1.5 1.5 0 0 0 1.5-1.3l.7-9" />
                        </svg>
                      </button>
                      <div className="text-right">
                        <div className="tabular-nums">
                          {centsToDisplay(bill.totalCents)}
                        </div>
                        <div className="text-xs text-[color:var(--muted)]">
                          {claimStatus(bill, claimed[bill.id])}
                        </div>
                      </div>
                    </div>
                  </div>
                </SwipeToDelete>
              ))}
            </div>
          </>
        )}

        {/* Tabs view */}
        {view === "tabs" && (
          <>
            <div className="flex items-center justify-between gap-4 mb-8">
              <div className="min-w-0 flex-1">
                <p className="text-sm text-[color:var(--muted)]">
                  Upload multiple receipts and invite friends to upload theirs.
                  Everyone claims their portion and settles up once.
                </p>
              </div>
              <Link
                href="/new-tab"
                className="btn btn-primary shrink-0 whitespace-nowrap"
              >
                + New tab
              </Link>
            </div>

            <div className="space-y-3">
              {!tabs && <ListPlaceholder failed={tabsFailed} />}
              {tabs && tabs.length === 0 && (
                <div className="card p-8 text-center">
                  <p className="text-[color:var(--muted)]">No tabs yet.</p>
                  <Link
                    href="/new-tab"
                    className="btn btn-primary mt-4 inline-flex"
                  >
                    Create your first tab
                  </Link>
                </div>
              )}
              {tabs?.map((t) => (
                <TabCard key={t.id} tab={t} />
              ))}
            </div>
          </>
        )}
      </section>
      <Footer />
    </main>
  );
}

function claimStatus(bill: Bill, claimedCents: number | null | undefined): string {
  if (claimedCents === undefined) return "…";
  if (claimedCents === null) return "Couldn't load claims";
  const outstanding = bill.totalCents - claimedCents;
  if (outstanding < 0) {
    return `Paid ${centsToDisplay(claimedCents)} · +${centsToDisplay(-outstanding)}`;
  }
  return outstanding === 0 ? "Settled" : `Still owed ${centsToDisplay(outstanding)}`;
}

/** Skeleton rows while a list loads, or a retry if it failed or is stuck. */
function ListPlaceholder({ failed }: { failed: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => clearTimeout(timer);
  }, []);

  if (failed || slow) {
    return (
      <div className="card p-8 text-center">
        <p className="text-[color:var(--muted)]">
          {failed ? "Couldn't load this list." : "This is taking longer than usual."}
        </p>
        <button
          type="button"
          className="btn btn-primary mt-4"
          onClick={() => window.location.reload()}
        >
          Try again
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="h-[74px] animate-pulse rounded-[18px] bg-[color:var(--border)]"
        />
      ))}
    </div>
  );
}

function TabCard({ tab }: { tab: Tab }) {
  return (
    <div className="group card flex items-center p-4 hover:border-[color:var(--color-accent)]">
      <Link
        href={`/tab/${tab.id}?owner=1`}
        className="flex min-w-0 flex-1 items-center justify-between"
      >
        <div className="min-w-0">
          <div className="truncate font-semibold">
            {tab.title}
          </div>
          <div className="text-xs text-[color:var(--muted)]">
            {formatDate(tab.createdAt)} · {tab.members.length} member
            {tab.members.length === 1 ? "" : "s"} · {tab.receiptIds.length} receipt
            {tab.receiptIds.length === 1 ? "" : "s"}
          </div>
        </div>
      </Link>
    </div>
  );
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}
