import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate } from "remotion";
import { colors, springs } from "../theme";
import { fontFamilies } from "../fonts";
import { Italicize } from "../components/Italicize";
import { BackgroundGrid } from "../components/BackgroundGrid";
import { SectionEyebrow } from "../components/SectionEyebrow";
import { RippleCard } from "../components/RippleCard";
import { springTo, clamped, formatMoney } from "../utils";

const SHOT_START = 870;

const PAYOUT_ROWS = [
  { name: "Spring Cosmetics S/26", views: "894K", rate: "$1.50/1K", amount: "$1,341" },
  { name: "Snackfit Q2", views: "412K", rate: "$2.00/1K", amount: "$824" },
  { name: "Skinjoy", views: "1.2M", rate: "$1.00/1K", amount: "$1,200" },
  { name: "Tier 3 bonus", views: "—", rate: "—", amount: "$500" },
];

const TOTAL = 3865;

// Confetti particle ─ deterministic so SSR renders match
function makeParticles(count: number) {
  const arr: { x: number; y: number; vx: number; vy: number; color: string; size: number }[] = [];
  for (let i = 0; i < count; i++) {
    // Pseudo-random based on index
    const angle = (i / count) * Math.PI * 2;
    const speed = 4 + ((i * 13) % 7);
    arr.push({
      x: 0,
      y: 0,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 3,
      // Brand-blue palette — primary + primaryLight + primaryPale rotation
      color:
        i % 3 === 0
          ? colors.primary
          : i % 3 === 1
            ? colors.primaryLight
            : colors.primaryPale,
      size: 6 + ((i * 7) % 6),
    });
  }
  return arr;
}
const PARTICLES = makeParticles(28);

export const Shot5Earn: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // ── 5A — Counter morph (views → bonus across campaigns) ──────────
  // Views counter (894,772) sits center, then morphs into a single-post
  // earned figure, then ANIMATES UP to the aggregate (codex critique #4).
  const viewsValue = 894_772;
  const earnedSingle = 1_341.5;
  const earnedAggregate = 3_865.0;

  const morphStart = SHOT_START + 10;
  const morphProgress = clamped(frame, [morphStart, morphStart + 30], [0, 1]);
  // Phase indicator
  const isEarnings = morphProgress > 0.5;

  // Counter ramps from earnedSingle → earnedAggregate over ~60 frames
  // starting at +50 (after the morph settles).
  const rampStart = SHOT_START + 50;
  const rampProgress = clamped(frame, [rampStart, rampStart + 60], [0, 1]);
  const rampedAmount = interpolate(
    rampProgress,
    [0, 1],
    [earnedSingle, earnedAggregate],
  );

  // Label changes to reflect the AGGREGATE story.
  const counterLabel = isEarnings
    ? "VIEW BONUS ACROSS CAMPAIGNS"
    : "VIEWS · LIVE";
  const counterValue = isEarnings
    ? formatMoney(rampedAmount)
    : viewsValue.toLocaleString();
  const counterColor = isEarnings ? colors.primary : colors.glassText;

  // Pulse on transition
  const transitionPulse =
    Math.abs(morphProgress - 0.5) < 0.1 ? 1.05 - Math.abs(morphProgress - 0.5) * 5 : 1;

  // ── 5B — View-bonus chip (pulled forward) ────────────────────────
  const cardStart = SHOT_START + 30;
  const cardOpacity = clamped(frame, [cardStart, cardStart + 18], [0, 1]);
  const cardY = interpolate(
    clamped(frame, [cardStart, cardStart + 18], [0, 1]),
    [0, 1],
    [40, 0],
  );

  const chipStart = SHOT_START + 80;
  const chipT = springTo(frame, chipStart, fps, springs.snap);
  const chipX = interpolate(chipT, [0, 1], [200, 0]);
  const chipOpacity = clamped(frame, [chipStart, chipStart + 14], [0, 1]);
  const chipRingActive = frame >= chipStart + 16 && frame <= chipStart + 30;

  // ── 5C — Payout drawer slides in (codex fix #4: move to +60) ─────
  const drawerStart = SHOT_START + 60;
  const drawerT = springTo(frame, drawerStart, fps, springs.snap);
  const drawerX = interpolate(drawerT, [0, 1], [800, 0]);
  const drawerOpacity = clamped(frame, [drawerStart, drawerStart + 14], [0, 1]);

  // ── 5D — Paid + toast ────────────────────────────────────────────
  const paidStart = SHOT_START + 200;
  const paidT = springTo(frame, paidStart, fps, springs.overshoot);
  const paidOpacity = clamped(frame, [paidStart, paidStart + 18], [0, 1]);

  const toastStart = SHOT_START + 260;
  const toastOpacity = clamped(frame, [toastStart, toastStart + 16], [0, 1]);
  const toastY = interpolate(
    clamped(frame, [toastStart, toastStart + 16], [0, 1]),
    [0, 1],
    [-40, 0],
  );

  return (
    <AbsoluteFill style={{ background: colors.background }}>
      <BackgroundGrid opacity={0.4} drift={0.06} />

      {/* Headline (left) */}
      <div style={{ position: "absolute", top: 96, left: 96 }}>
        <SectionEyebrow text="EARNINGS" accent={colors.primary} />
        <div
          style={{
            marginTop: 16,
            fontFamily: fontFamilies.sans,
            fontWeight: 800,
            fontSize: 96,
            color: colors.glassText,
            letterSpacing: "-0.025em",
            lineHeight: 1,
            opacity: clamped(frame, [SHOT_START + 8, SHOT_START + 40], [0, 1]),
          }}
        >
          Track <Italicize word="every" size={108} /> dollar.
        </div>
      </div>

      {/* The CENTER counter — morphs from views to earnings */}
      <div
        style={{
          position: "absolute",
          top: 360,
          left: 96,
          width: 1100,
          opacity: clamped(frame, [SHOT_START, SHOT_START + 14], [0, 1]),
        }}
      >
        <div
          style={{
            fontFamily: fontFamilies.sans,
            fontSize: 13,
            fontWeight: 600,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
            color: isEarnings ? colors.success : colors.glassTextMuted,
            marginBottom: 12,
          }}
        >
          {counterLabel}
        </div>
        <div
          style={{
            fontFamily: fontFamilies.sans,
            fontWeight: 800,
            fontSize: 136,
            color: counterColor,
            letterSpacing: "-0.03em",
            fontVariantNumeric: "tabular-nums",
            lineHeight: 1,
            transform: `scale(${transitionPulse})`,
            transition: "color 0.3s",
          }}
        >
          {counterValue}
        </div>
      </div>

      {/* RIGHT — Campaign card */}
      {frame >= cardStart && (
        <div
          style={{
            position: "absolute",
            top: 320,
            left: 1240,
            width: 580,
            opacity: cardOpacity,
            transform: `translateY(${cardY}px)`,
          }}
        >
          <RippleCard padding={24}>
            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 11,
                fontWeight: 600,
                color: colors.primary,
                textTransform: "uppercase",
                letterSpacing: "0.12em",
                marginBottom: 8,
              }}
            >
              TOP CAMPAIGN THIS MONTH
            </div>
            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 22,
                fontWeight: 700,
                color: colors.glassText,
                marginBottom: 4,
              }}
            >
              Spring Cosmetics S/26
            </div>
            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 13,
                color: colors.glassTextMuted,
                marginBottom: 20,
              }}
            >
              $1.50 per 1K views · cap $500
            </div>

            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 13,
                color: colors.glassTextMuted,
                marginBottom: 6,
              }}
            >
              Earned from this campaign
            </div>
            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 40,
                fontWeight: 700,
                color: colors.primary,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              $1,341.50
            </div>
          </RippleCard>

          {/* View-bonus chip — magnetic snap */}
          {frame >= chipStart && (
            <div
              style={{
                marginTop: 14,
                opacity: chipOpacity,
                transform: `translateX(${chipX}px)`,
              }}
            >
              <RippleCard
                padding={14}
                conicRing={chipRingActive}
                conicAngle={(frame - chipStart) * 6}
                style={{
                  background: `${colors.primary}10`,
                  border: `1px solid ${colors.primary}33`,
                  display: "inline-block",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    fontFamily: fontFamilies.sans,
                  }}
                >
                  <span style={{ fontWeight: 700, fontSize: 14, color: colors.primary }}>
                    +$0.50/1K
                  </span>
                  <span style={{ fontSize: 13, color: colors.glassText }}>
                    @ 500K threshold reached ✓
                  </span>
                </div>
              </RippleCard>
            </div>
          )}
        </div>
      )}

      {/* Payout drawer (right, slides in) */}
      {frame >= drawerStart && (
        <div
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            width: 720,
            background: "rgba(255, 255, 255, 0.92)",
            backdropFilter: "blur(24px)",
            borderLeft: `1px solid ${colors.glassBorder}`,
            boxShadow: "-20px 0 40px rgba(0,0,0,0.08)",
            transform: `translateX(${drawerX}px)`,
            opacity: drawerOpacity,
            padding: 48,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 32,
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: "0.14em",
                  textTransform: "uppercase",
                  color: colors.glassTextMuted,
                  fontFamily: fontFamilies.sans,
                }}
              >
                PAYOUT · MAY 2026
              </div>
              <div
                style={{
                  fontFamily: fontFamilies.sans,
                  fontSize: 30,
                  fontWeight: 700,
                  color: colors.glassText,
                  marginTop: 4,
                }}
              >
                Ready to pay
              </div>
            </div>
            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 13,
                color: colors.glassTextMuted,
                padding: "6px 12px",
                border: `1px solid ${colors.glassBorder}`,
                borderRadius: 8,
              }}
            >
              ⬇ Invoice
            </div>
          </div>

          {/* Rows */}
          {PAYOUT_ROWS.map((row, i) => {
            const rowStart = drawerStart + 14 + i * 8;
            const rowOpacity = clamped(frame, [rowStart, rowStart + 14], [0, 1]);
            return (
              <div
                key={row.name}
                style={{
                  display: "grid",
                  gridTemplateColumns: "2fr 1fr 1.2fr 1fr",
                  alignItems: "center",
                  padding: "16px 0",
                  borderBottom: `1px solid ${colors.glassBorder}`,
                  fontFamily: fontFamilies.sans,
                  opacity: rowOpacity,
                  transform: `translateX(${interpolate(rowOpacity, [0, 1], [-30, 0])}px)`,
                }}
              >
                <span style={{ fontSize: 14, fontWeight: 600, color: colors.glassText }}>
                  {row.name}
                </span>
                <span style={{ fontSize: 13, color: colors.glassTextMuted, fontVariantNumeric: "tabular-nums" }}>
                  {row.views}
                </span>
                <span style={{ fontSize: 13, color: colors.glassTextMuted }}>{row.rate}</span>
                <span style={{ fontSize: 15, fontWeight: 700, color: colors.glassText, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                  {row.amount}
                </span>
              </div>
            );
          })}

          {/* Total */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "3.2fr 1fr",
              alignItems: "baseline",
              padding: "20px 0",
              borderTop: `2px solid ${colors.glassText}`,
              marginTop: 12,
              opacity: clamped(frame, [drawerStart + 46, drawerStart + 60], [0, 1]),
            }}
          >
            <span style={{ fontFamily: fontFamilies.sans, fontSize: 18, fontWeight: 700, color: colors.glassText }}>
              Total May
            </span>
            <span
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 36,
                fontWeight: 800,
                color: colors.primary,
                textAlign: "right",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              $3,865
            </span>
          </div>

          {/* Pay-out button or paid confirmation */}
          <div style={{ marginTop: "auto" }}>
            {frame < paidStart ? (
              <div
                style={{
                  background: colors.primary,
                  color: "#fff",
                  fontFamily: fontFamilies.sans,
                  fontSize: 16,
                  fontWeight: 600,
                  padding: "18px 24px",
                  borderRadius: 12,
                  textAlign: "center",
                  boxShadow: "0 8px 32px rgba(37,99,235,0.32)",
                  opacity: clamped(frame, [drawerStart + 60, drawerStart + 80], [0, 1]),
                }}
              >
                Pay out $3,865 → Stripe Connect →
              </div>
            ) : (
              <div
                style={{
                  background: `${colors.primary}14`,
                  color: colors.primary,
                  fontFamily: fontFamilies.sans,
                  fontSize: 16,
                  fontWeight: 700,
                  padding: "20px 24px",
                  borderRadius: 12,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 12,
                  opacity: paidOpacity,
                  transform: `scale(${interpolate(paidT, [0, 1], [0.92, 1])})`,
                }}
              >
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke={colors.primary} strokeWidth="3">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M9 12l2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                Paid to bank ·· 4831
              </div>
            )}
          </div>

          {/* Confetti — emits at paidStart */}
          {frame >= paidStart && frame <= paidStart + 50 && (
            <div
              style={{
                position: "absolute",
                left: 360,
                bottom: 130,
                width: 4,
                height: 4,
                pointerEvents: "none",
              }}
            >
              {PARTICLES.map((p, i) => {
                const t = (frame - paidStart) / 50;
                const x = p.vx * (frame - paidStart) * 1.2;
                const y = p.vy * (frame - paidStart) * 1.2 + 0.3 * Math.pow(frame - paidStart, 2);
                const opacity = interpolate(t, [0, 0.2, 0.9, 1], [0, 1, 1, 0]);
                return (
                  <div
                    key={i}
                    style={{
                      position: "absolute",
                      left: x,
                      top: y,
                      width: p.size,
                      height: p.size,
                      background: p.color,
                      borderRadius: i % 3 === 0 ? "50%" : 2,
                      opacity,
                      transform: `rotate(${(frame - paidStart) * 8 + i * 30}deg)`,
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Brand-request toast — top-right */}
      {frame >= toastStart && (
        <div
          style={{
            position: "absolute",
            top: 80,
            right: 760,
            width: 360,
            opacity: toastOpacity,
            transform: `translateY(${toastY}px)`,
          }}
        >
          <RippleCard
            variant="surface"
            padding={16}
            style={{
              border: `1px solid ${colors.primary}40`,
              boxShadow: `0 12px 30px ${colors.primary}22`,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                fontFamily: fontFamilies.sans,
              }}
            >
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  background: colors.primary,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "#fff",
                  fontSize: 18,
                  fontWeight: 700,
                }}
              >
                D
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: colors.glassText }}>
                  Ribbon Studio wants 1 more clip
                </div>
                <div style={{ fontSize: 11, color: colors.glassTextMuted, marginTop: 2 }}>
                  Open in Discord →
                </div>
              </div>
            </div>
          </RippleCard>
        </div>
      )}
    </AbsoluteFill>
  );
};
