import { Clapperboard, Megaphone, Wallet } from "lucide-react";
import { CausticCanvas } from "./CausticCanvas";

/**
 * S4 - STILL POOLS. Five real capabilities in a 2+3 asymmetric bento.
 * The two big cells carry their own slow caustic canvases; the three small
 * ones are quiet ink panels with a single lucide glyph. Every claim below is
 * grounded in the product (lib/plan-features.ts, lib/pricing-display.ts,
 * app/page.tsx).
 */
export function PoolsSection() {
  return (
    <section aria-label="What RippleUGC runs for you" className="py-28 md:py-40">
      <div className="mx-auto w-full max-w-[1400px] px-5 md:px-10">
        <h2 className="fable-display max-w-[22ch] text-3xl font-bold tracking-tight text-[#EEF2F7] md:text-5xl">
          Everything between filming and getting paid.
        </h2>

        <div className="mt-14 grid grid-cols-1 gap-4 md:grid-cols-12 md:gap-5">
          {/* A - Auto-posting */}
          <article className="relative overflow-hidden rounded-[20px] border border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)] bg-[#0A0E1A] p-8 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] md:col-span-7 md:min-h-[320px] md:p-10">
            <CausticCanvas variant="bloom" />
            <div className="relative z-10 flex h-full flex-col justify-between gap-10">
              <p className="fable-mono text-xs lowercase tracking-wide text-[#8A94A8]">
                tiktok / instagram / youtube / facebook
              </p>
              <div>
                <h3 className="fable-display text-2xl font-bold tracking-tight text-[#EEF2F7] md:text-3xl">
                  Auto-posting
                </h3>
                <p className="mt-3 max-w-[46ch] text-base leading-relaxed text-[#8A94A8]">
                  Queue once. Every post goes out on schedule through official
                  APIs, with auto-spaced timing and automatic retries on
                  temporary failures.
                </p>
              </div>
            </div>
          </article>

          {/* B - Account warmup */}
          <article className="relative overflow-hidden rounded-[20px] border border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)] bg-[#0A0E1A] p-8 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] md:col-span-5 md:min-h-[320px] md:p-10">
            <CausticCanvas variant="rings" />
            <div className="relative z-10 flex h-full flex-col justify-end">
              <h3 className="fable-display text-2xl font-bold tracking-tight text-[#EEF2F7] md:text-3xl">
                Account warmup
              </h3>
              <p className="mt-3 max-w-[40ch] text-base leading-relaxed text-[#8A94A8]">
                Fresh accounts ramp up activity gradually on a daily warmup
                schedule, protecting reach before they carry your posting
                load.
              </p>
            </div>
          </article>

          {/* C - Editor pipeline */}
          <article className="rounded-[20px] border border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)] bg-[#0A0E1A] p-8 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] md:col-span-4 md:min-h-[220px]">
            <Clapperboard aria-hidden="true" size={22} strokeWidth={1.5} className="text-[#4AE8C8]" />
            <h3 className="fable-display mt-5 text-xl font-bold tracking-tight text-[#EEF2F7]">
              Editor pipeline
            </h3>
            <p className="mt-2.5 text-[15px] leading-relaxed text-[#8A94A8]">
              Editors drop finished cuts in Drive. RippleUGC imports what is
              marked ready and lines it up.
            </p>
          </article>

          {/* D - Earnings view */}
          <article className="rounded-[20px] border border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)] bg-[#0A0E1A] p-8 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] md:col-span-4 md:min-h-[220px]">
            <Wallet aria-hidden="true" size={22} strokeWidth={1.5} className="text-[#4AE8C8]" />
            <h3 className="fable-display mt-5 text-xl font-bold tracking-tight text-[#EEF2F7]">
              Earnings view
            </h3>
            <p className="mt-2.5 text-[15px] leading-relaxed text-[#8A94A8]">
              Per-video rates, campaign totals and payouts in one ledger,
              exportable to CSV any time.
            </p>
          </article>

          {/* E - Campaigns */}
          <article className="rounded-[20px] border border-[color-mix(in_srgb,var(--loud-text)_10%,transparent)] bg-[#0A0E1A] p-8 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] md:col-span-4 md:min-h-[220px]">
            <Megaphone aria-hidden="true" size={22} strokeWidth={1.5} className="text-[#4AE8C8]" />
            <h3 className="fable-display mt-5 text-xl font-bold tracking-tight text-[#EEF2F7]">
              Campaigns
            </h3>
            <p className="mt-2.5 text-[15px] leading-relaxed text-[#8A94A8]">
              Brand campaigns with briefs and approvals, so nothing ships
              before everyone signs off.
            </p>
          </article>
        </div>
      </div>
    </section>
  );
}
