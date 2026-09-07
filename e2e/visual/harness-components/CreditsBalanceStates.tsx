"use client";

/**
 * Visual harness for the REAL `components/credits/CreditBalanceCard.tsx`.
 *
 * The component is IMPORTED, never copied.
 *
 * ⚠️ THE `lite` CASE IS THE ONE TO LOOK AT. Owner spec Q8: a LITE creator sees
 * no balance, no price and no upsell. On screen it must be an EMPTY dashed slot
 * with the label above it and nothing inside — if a number ever appears there,
 * the single most likely way this design goes wrong has happened.
 *
 * ─── WHY MOST CASES ARE PROP-DRIVEN AND EXACTLY ONE IS FETCH-DRIVEN ───────
 * `window.fetch` is a SINGLE global. Seven cards each installing their own stub
 * would race — the last effect to run would win and every card on the page
 * would silently render the same fixture, which is a screenshot that looks fine
 * and proves nothing. So the stub is installed ONCE, by the page, and drives
 * ONE card (the "live fetch" case) whose job is to prove the component's own
 * request/parse/branch path works end to end. The remaining cases are fed by
 * prop, deterministically, to pin the seven renders.
 *
 * Nothing here reaches an endpoint or the (production) database: the stub
 * intercepts `/api/credits/balance` and delegates everything else (Next's
 * dev-time HMR traffic) to the real `fetch`.
 */
import { useEffect, useState } from "react";
import {
  CREDIT_BALANCE_FIXTURES,
  type CreditBalanceFixtureKey,
} from "@/e2e/visual/fixtures/credits-balance";
import { CreditBalanceCard } from "@/components/credits/CreditBalanceCard";

const ORDER: readonly {
  key: CreditBalanceFixtureKey;
  label: string;
  note: string;
}[] = [
  { key: "healthy", label: "Healthy (MAX, 412 of 500)", note: "the ordinary render" },
  { key: "low", label: "Low (PRO, 3 left)", note: "Q6 — warned before composing" },
  { key: "empty", label: "Empty (PRO, 0 left)", note: "next Schedule press is the 402" },
  { key: "singular", label: "Exactly 1 credit", note: '"1 credit", never "1 credits"' },
  { key: "large", label: "Four digits (1487)", note: "the number must not shove the layout" },
  {
    key: "frozen",
    label: "Frozen by an operator",
    note: "no top-up button — money would not help",
  },
  {
    key: "lite",
    label: "LITE — owner spec Q8",
    note: "MUST BE EMPTY: no balance, no price, no upsell",
  },
];

function Slot({
  testId,
  label,
  note,
  children,
}: {
  testId: string;
  label: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2" data-testid={testId}>
      <h2 className="text-xs uppercase tracking-wider text-themed-dim">{label}</h2>
      <p className="text-[11px] text-themed-dim">{note}</p>
      {/*
        A dashed slot with a floor height, so "the component rendered nothing"
        is VISIBLE as an empty box rather than indistinguishable from a case
        that was never laid out. That distinction is the whole Q8 check.

        ⚠️ THE GEOMETRY IS AN INLINE STYLE, NOT A TAILWIND CLASS, AND IT HAS TO
        BE. `tailwind.config.ts` scans only `./app/**` and `./components/**`, so
        a utility used ONLY in this directory is purged from the build. A
        `min-h-[3rem]` here silently resolved to `min-height: 0px` and collapsed
        the LITE slot to a 2px line — the empty box that IS the evidence became
        invisible. Classes that also appear under app/ or components/ survive by
        luck; anything load-bearing here must not rely on that.
      */}
      <div
        className="rounded-2xl border border-dashed border-themed p-2"
        style={{ minHeight: "3rem" }}
      >
        {children}
      </div>
    </section>
  );
}

export function CreditsBalanceStates() {
  const [stubbed, setStubbed] = useState(false);

  useEffect(() => {
    const real = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/credits/balance")) {
        return new Response(JSON.stringify(CREDIT_BALANCE_FIXTURES.healthy), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return real(input as RequestInfo, init);
    }) as typeof window.fetch;
    setStubbed(true);
    return () => {
      window.fetch = real;
    };
  }, []);

  return (
    <div className="mx-auto max-w-xl space-y-6 p-6">
      <h1 className="text-lg font-semibold text-themed">
        Harness: CreditBalanceCard — healthy, low, empty, singular, four-digit,
        frozen, the LITE (Q8) empty case, and one live-fetch render
      </h1>

      {ORDER.map((c) => (
        <Slot
          key={c.key}
          testId={`credit-balance-case-${c.key}`}
          label={c.label}
          note={c.note}
        >
          <CreditBalanceCard
            balance={CREDIT_BALANCE_FIXTURES[c.key]}
            onBuyCredits={() => {}}
          />
        </Slot>
      ))}

      <Slot
        testId="credit-balance-case-fetched"
        label="Live fetch (stubbed endpoint)"
        note="no `balance` prop — the component requests /api/credits/balance itself"
      >
        {stubbed ? <CreditBalanceCard onBuyCredits={() => {}} /> : null}
      </Slot>
    </div>
  );
}
