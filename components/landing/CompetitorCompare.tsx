"use client";

/**
 * Buffer vs Repurpose vs Ripple. Checks on Ripple. Numbers, not a paragraph.
 *
 * Owner, 2026-09-18: landing compare against Buffer and Repurpose. Keep it
 * short. Ripple costs more. They do not edit or warm up.
 */
import { Check } from "lucide-react";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import { competitorCompare } from "@/lib/landing/competitor-compare";
import { formatMoney } from "@/lib/landing/earnings-flow";

function Cell({
  win,
  children,
}: {
  win?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      role="cell"
      className={
        win
          ? "flex items-center justify-end gap-1.5 text-end"
          : "nums text-end text-[15px] text-[#5b6570]"
      }
    >
      {win ? (
        <Check
          className="h-4 w-4 shrink-0 text-[var(--landing-blue)]"
          aria-hidden="true"
        />
      ) : null}
      <span
        className={
          win
            ? "nums text-[15px] font-semibold text-[#08090a]"
            : undefined
        }
      >
        {children}
      </span>
    </div>
  );
}

export default function CompetitorCompare() {
  const t = useEditorT("landing");
  const price = (usd: number) => t("compare.price", { price: formatMoney(usd) });

  const rows = [
    {
      key: "month",
      label: t("compare.row.month"),
      buffer: price(competitorCompare.bufferMonthUsd),
      repurpose: price(competitorCompare.repurposeMonthUsd),
      ripple: price(competitorCompare.rippleMonthUsd),
      win: true,
    },
    {
      key: "post",
      label: t("compare.row.post"),
      buffer: t("compare.buffer.post"),
      repurpose: t("compare.repurpose.post"),
      ripple: t("compare.ripple.post"),
      win: true,
    },
    {
      key: "edit",
      label: t("compare.row.edit"),
      buffer: t("compare.no"),
      repurpose: t("compare.no"),
      ripple: t("compare.yes"),
      win: true,
    },
    {
      key: "warmup",
      label: t("compare.row.warmup"),
      buffer: t("compare.no"),
      repurpose: t("compare.no"),
      ripple: t("compare.yes"),
      win: true,
    },
    {
      key: "vpn",
      label: t("compare.row.vpn"),
      buffer: t("compare.buffer.vpn"),
      repurpose: t("compare.repurpose.vpn"),
      ripple: t("compare.ripple.vpn"),
      win: true,
    },
  ] as const;

  return (
    <section
      data-competitor-compare=""
      className="w-full py-20 md:py-28"
      style={{
        paddingInline: "var(--landing-edge)",
      }}
      aria-labelledby="competitor-compare-heading"
    >
      <div className="mx-auto w-full max-w-[1280px]">
        <h2
          id="competitor-compare-heading"
          className="text-[clamp(2rem,5.55vw,4.6rem)] leading-[1.04] tracking-[-0.032em]"
          style={{ color: "#08090a", fontWeight: 700 }}
        >
          {t("compare.heading")
            .split(/(Ripple)/)
            .map((chunk, i) =>
              chunk === "Ripple" ? (
                <span
                  key={i}
                  className="font-script font-normal not-italic text-[var(--landing-blue)]"
                >
                  {chunk}
                </span>
              ) : (
                <span key={i}>{chunk}</span>
              ),
            )}
        </h2>

        <div role="table" className="mt-12 w-full">
          <div
            role="row"
            className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.15fr)] gap-3 border-b border-[#e6e8eb] pb-3"
          >
            <div role="columnheader" />
            <div
              role="columnheader"
              className="text-end font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[#5b6570]"
            >
              {/* i18n-exempt: product name */}
              Buffer
            </div>
            <div
              role="columnheader"
              className="text-end font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[#5b6570]"
            >
              {/* i18n-exempt: product name */}
              Repurpose
            </div>
            <div
              role="columnheader"
              className="text-end font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[#08090a]"
            >
              {/* i18n-exempt: product name */}
              Ripple
            </div>
          </div>
          {rows.map((row) => (
            <div
              key={row.key}
              role="row"
              data-compare-row={row.key}
              className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.15fr)] items-center gap-3 border-b border-[#e6e8eb] py-4 last:border-b-0"
            >
              <div role="rowheader" className="text-[15px] text-[#5b6570]">
                {row.label}
              </div>
              <Cell>{row.buffer}</Cell>
              <Cell>{row.repurpose}</Cell>
              <Cell win={row.win}>{row.ripple}</Cell>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
