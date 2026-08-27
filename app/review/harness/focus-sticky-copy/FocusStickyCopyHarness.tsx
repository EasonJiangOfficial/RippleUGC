"use client";

/**
 * See ./page.tsx for the mechanism and the three tickets.
 *
 * WHY THE "BEFORE" SHAPES ARE PASTED IN. `/review/harness/**` is excluded from
 * both the sticky-bar guard and the user-facing-copy guard precisely so a
 * harness can reproduce a retired treatment next to its replacement. Nothing
 * here is product copy or a product surface.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";

import { WizardShell } from "@/components/onboarding/WizardChrome";
import { HiddenCampaignDisclosure } from "@/components/dashboard/HiddenCampaignDisclosure";

/** Bright, busy content for a sticky bar to sit over — the exposure that matters. */
function ScrollBed({ rows = 14 }: { readonly rows?: number }) {
  return (
    <div className="mx-auto max-w-3xl px-4 sm:px-6 py-6 space-y-3">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="rounded-xl border border-themed p-4"
          style={{
            // Deliberately loud: a translucent plate's contrast is a function
            // of whatever is behind it, so "behind it" has to be worth looking
            // at. These are stand-ins for the video thumbnails the real feeds
            // scroll under their bars.
            background: `hsl(${(i * 47) % 360} 85% ${i % 2 ? 62 : 46}%)`,
            color: i % 2 ? "#0b0b0c" : "#ffffff",
          }}
        >
          <p className="text-sm font-semibold">Row {i + 1}</p>
          <p className="text-xs opacity-90">
            Content scrolls under the bar. That is the whole exposure.
          </p>
        </div>
      ))}
    </div>
  );
}

function Section({
  n,
  title,
  note,
  children,
}: {
  readonly n: string;
  readonly title: string;
  readonly note: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="border-b border-themed">
      <header className="mx-auto max-w-3xl px-4 sm:px-6 pt-8 pb-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-themed-dim">
          {n}
        </p>
        <h2 className="text-lg font-semibold text-themed">{title}</h2>
        <p className="mt-1 text-xs text-themed-muted">{note}</p>
      </header>
      {children}
    </section>
  );
}

export function FocusStickyCopyHarness({
  dark,
  before,
}: {
  readonly dark: boolean;
  readonly before: boolean;
}) {
  /**
   * The arrows from components/posts/PostCalendar.tsx:504,523 verbatim. In
   * BEFORE mode the inline style restores `transition-property: all`, which
   * outranks the stylesheet override and animates the box-shadow halo again.
   */
  const arrowCls =
    "p-2 rounded-xl bg-themed-hover text-themed-muted hover:text-themed transition-all";
  const beforeStyle = before
    ? ({ transitionProperty: "all", transitionDuration: "200ms" } as const)
    : undefined;

  /*
   * The shipped bar's light half was `gray-50/80`; it is spelled with the
   * --background token here instead (#f7f7f5 vs #f9fafb — indistinguishable
   * at 80% behind a backdrop-blur). The specimen this section exists to show
   * is the TRANSLUCENT plate over scrolling content, not the hue, and that
   * survives verbatim. `no-hardcoded-palette` reads live class strings.
   */
  const wizardBarBefore =
    "sticky top-0 z-40 border-b border-themed bg-[color-mix(in_srgb,var(--background)_80%,transparent)] backdrop-blur-md";
  const brandFooterBefore =
    "sticky bottom-0 z-[40] flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-t border-themed bg-[color-mix(in_srgb,var(--surface)_80%,transparent)] backdrop-blur-md";
  const brandFooterAfter =
    "sticky bottom-0 z-[40] flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-t border-themed bg-[var(--surface)]";
  const alertsBarBefore =
    "sticky top-0 z-10 -mx-1 rounded-xl border border-themed bg-[var(--surface-primary,rgba(0,0,0,0.02))] px-3 py-2 backdrop-blur surface-card";
  const alertsBarAfter =
    "sticky top-0 z-10 -mx-1 rounded-xl border border-themed px-3 py-2 surface-card";

  return (
    <div className={dark ? "dark" : ""}>
      <div className="min-h-screen bg-[var(--background)] text-themed">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 pt-8">
          <h1 className="text-xl font-semibold">
            Focus ring · sticky plates · disclosure copy
          </h1>
          <p className="mt-1 text-xs text-themed-muted">
            {before ? "BEFORE — as it shipped" : "AFTER — with the fix"} ·{" "}
            {dark ? "dark" : "light"}
          </p>
        </div>

        <Section
          n="1 · b41380c0"
          title="Focus halo, PostCalendar month arrows"
          note="Tab to an arrow and read the ring IMMEDIATELY. Before: it eases in over 200ms and measures fully transparent at t=0. After: it is there on the frame focus lands."
        >
          <div className="mx-auto max-w-3xl px-4 sm:px-6 pb-8 flex items-center gap-3">
            <button
              type="button"
              data-testid="focus-arrow-prev"
              className={arrowCls}
              style={beforeStyle}
              aria-label="Previous month"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-sm font-medium tabular-nums">August 2026</span>
            <button
              type="button"
              data-testid="focus-arrow-next"
              className={arrowCls}
              style={beforeStyle}
              aria-label="Next month"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </Section>

        <Section
          n="3 · cdcda74e"
          title="Hidden-deal disclosure — both scopes"
          note="Brand scope discloses unconditionally; community scope only when a count is withheld. The noun changes, the meaning must not."
        >
          <div className="mx-auto max-w-3xl px-4 sm:px-6 pb-8 space-y-4">
            <div className="rounded-xl border border-themed overflow-hidden">
              <p className="px-4 pt-2 text-[11px] uppercase tracking-wider text-themed-dim">
                Brand · 2 withheld
              </p>
              <HiddenCampaignDisclosure count={2} admitsPersonal={false} />
            </div>
            <div className="rounded-xl border border-themed overflow-hidden">
              <p className="px-4 pt-2 text-[11px] uppercase tracking-wider text-themed-dim">
                Brand · 0 withheld
              </p>
              <HiddenCampaignDisclosure count={0} admitsPersonal={false} />
            </div>
            <div className="rounded-xl border border-themed overflow-hidden">
              <p className="px-4 pt-2 text-[11px] uppercase tracking-wider text-themed-dim">
                Community · 1 withheld
              </p>
              <HiddenCampaignDisclosure count={1} admitsPersonal />
            </div>
            <div className="rounded-xl border border-themed overflow-hidden">
              <p className="px-4 pt-2 text-[11px] uppercase tracking-wider text-themed-dim">
                Community · 2 withheld
              </p>
              <HiddenCampaignDisclosure count={2} admitsPersonal />
            </div>
          </div>
        </Section>

        <Section
          n="2a · 977b016c"
          title="Onboarding wizard top bar (real WizardShell)"
          note="Scroll the pane so the bar is genuinely stuck over content."
        >
          <div
            data-testid="wizard-scroller"
            className="mx-auto max-w-3xl h-[520px] overflow-y-auto border border-themed rounded-xl my-4"
          >
            {before ? (
              <div className="min-h-full bg-[var(--background)] flex flex-col">
                <div className={wizardBarBefore}>
                  <div className="mx-auto max-w-3xl px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
                    <span className="text-sm font-semibold text-themed hidden sm:inline">
                      Set up your first UGC deal
                    </span>
                    <span className="text-xs text-themed-dim whitespace-nowrap">
                      2/5 · Pick a creator
                    </span>
                  </div>
                </div>
                <ScrollBed />
              </div>
            ) : (
              <WizardShell step={2} onSkip={() => {}} skipping={false}>
                <ScrollBed />
              </WizardShell>
            )}
          </div>
        </Section>

        <Section
          n="2b · 977b016c"
          title="Brand onboarding footer bar"
          note="app/onboarding/brand/page.tsx:2652 — sticky bottom bar over the form."
        >
          <div
            data-testid="brand-footer-scroller"
            className="mx-auto max-w-3xl h-[520px] overflow-y-auto border border-themed rounded-xl my-4 flex flex-col"
          >
            <ScrollBed />
            <div className={before ? brandFooterBefore : brandFooterAfter}>
              <button
                type="button"
                className="text-sm text-themed-muted hover:text-themed transition-colors"
              >
                Back
              </button>
              <span className="text-xs text-themed-dim">Step 3 of 6</span>
              <button
                type="button"
                className="px-4 py-2 rounded-xl text-sm font-medium glass-button-primary"
              >
                Continue
              </button>
            </div>
          </div>
        </Section>

        <Section
          n="2c · 977b016c"
          title="Alerts filter bar (the third case, hiding behind an undefined token)"
          note="--surface-primary is never declared, so this fell back to rgba(0,0,0,0.02) under a backdrop-blur."
        >
          <div
            data-testid="alerts-scroller"
            className="mx-auto max-w-3xl h-[420px] overflow-y-auto border border-themed rounded-xl my-4 px-2"
          >
            <div className={before ? alertsBarBefore : alertsBarAfter}>
              <div className="flex items-center gap-2 text-xs text-themed-muted">
                <span className="font-medium text-themed">All alerts</span>
                <span>·</span>
                <span>Unread 4</span>
                <span>·</span>
                <span>Muted 2</span>
              </div>
            </div>
            <ScrollBed rows={10} />
          </div>
        </Section>

        <div className="h-16" />
      </div>
    </div>
  );
}
