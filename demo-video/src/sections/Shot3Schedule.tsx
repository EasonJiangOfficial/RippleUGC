import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate } from "remotion";
import { colors, springs } from "../theme";
import { fontFamilies } from "../fonts";
import { Italicize } from "../components/Italicize";
import { BackgroundGrid } from "../components/BackgroundGrid";
import { SectionEyebrow } from "../components/SectionEyebrow";
import { RippleCard } from "../components/RippleCard";
import { springTo, clamped, formatCountdown } from "../utils";

const SHOT_START = 360;

const CalendarCell: React.FC<{
  label: string;
  highlight?: boolean;
  filled?: boolean;
}> = ({ label, highlight, filled }) => (
  <div
    style={{
      width: 80,
      height: 92,
      border: `1px solid ${highlight ? colors.success : colors.glassBorder}`,
      borderRadius: 8,
      background: highlight ? `${colors.success}10` : colors.surface,
      padding: 8,
      display: "flex",
      flexDirection: "column",
      gap: 4,
      boxShadow: highlight ? `0 0 0 2px ${colors.success}33` : undefined,
    }}
  >
    <div style={{ fontSize: 10, color: colors.glassTextDim, fontWeight: 600 }}>
      {label}
    </div>
    {filled && (
      <div
        style={{
          width: "100%",
          height: 22,
          borderRadius: 4,
          background: colors.surfaceSecondary,
          marginTop: 4,
        }}
      />
    )}
  </div>
);

export const Shot3Schedule: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // ── 3A — Card lands in calendar slot (360–419) ────────────────────
  // Card enters from top edge and snaps into Wed 10AM slot.
  const cardStart = SHOT_START - 5; // small lead so it's mid-air on entry
  const cardSpring = springTo(frame, cardStart, fps, springs.overshoot);
  // Drops from y=-200 → y=0 (within the calendar slot area)
  const cardY = interpolate(cardSpring, [0, 1], [-260, 0]);
  const cardScale = interpolate(cardSpring, [0, 1], [1.05, 1]);
  // Slot highlight pulse when it lands
  const landedFrame = SHOT_START + 28;
  const slotPulse = clamped(frame, [landedFrame, landedFrame + 24], [0, 1]);

  // ── 3B — Warmup chip + tooltip (pulled forward) ───────────────────
  const chipStart = SHOT_START + 30;
  const chipOpacity = clamped(frame, [chipStart, chipStart + 14], [0, 1]);
  const chipScale = springTo(frame, chipStart, fps, springs.snap);
  const chipPulse = 1 + Math.sin(frame * 0.2) * 0.02;

  // Tooltip — the causal reveal — show immediately after chip
  const tooltipStart = SHOT_START + 36;
  // Held visible long after entry; codex critique: animate 36 → 120
  const tooltipOpacity = clamped(frame, [tooltipStart, tooltipStart + 16], [0, 1]);
  const tooltipY = interpolate(
    clamped(frame, [tooltipStart, tooltipStart + 16], [0, 1]),
    [0, 1],
    [12, 0],
  );

  // ── 3C — Browser silhouette + hearts (pulled forward) ─────────────
  const browserStart = SHOT_START + 90;
  const browserOpacity = clamped(frame, [browserStart, browserStart + 14], [0, 1]);

  // ── 3D — Countdown ────────────────────────────────────────────────
  // Hold "04:59" for first 30 frames (frozen, narrative pause), then count
  // down 04:59 → 00:00 over the rest of the shot.
  const totalSecondsAtStart = 60 * 4 + 59;
  const freezeFrames = 30;
  const tickStartFrame = SHOT_START + freezeFrames;
  const tickEndFrame = SHOT_START + 230;
  const elapsedFrames = clamped(
    frame,
    [tickStartFrame, tickEndFrame],
    [0, totalSecondsAtStart],
  );
  const remainingSeconds = Math.max(0, totalSecondsAtStart - elapsedFrames);
  // Ring stroke — guard divide-by-zero
  const ringProgress = elapsedFrames / totalSecondsAtStart;

  // Card lift on countdown == 0 (frame 590)
  const liftStart = SHOT_START + 230;
  const liftT = clamped(frame, [liftStart, liftStart + 10], [0, 1]);

  // Hearts flying out of browser
  const hearts = Array.from({ length: 8 }, (_, i) => i);

  return (
    <AbsoluteFill style={{ background: colors.background }}>
      <BackgroundGrid opacity={0.45} drift={0.06} />

      {/* LEFT 40% — headline */}
      <div style={{ position: "absolute", top: 96, left: 96, width: 600 }}>
        <SectionEyebrow text="SCHEDULE" accent={colors.tiktokAccent} />
        <div
          style={{
            marginTop: 16,
            fontFamily: fontFamilies.sans,
            fontWeight: 800,
            fontSize: 96,
            color: colors.glassText,
            letterSpacing: "-0.025em",
            lineHeight: 1,
            opacity: clamped(frame, [SHOT_START + 6, SHOT_START + 36], [0, 1]),
            transform: `translateY(${clamped(frame, [SHOT_START + 6, SHOT_START + 36], [40, 0])}px)`,
          }}
        >
          Drop. <Italicize word="Done." size={108} />
        </div>
        <div
          style={{
            marginTop: 18,
            fontFamily: fontFamilies.sans,
            fontSize: 18,
            color: colors.glassTextMuted,
            maxWidth: 460,
            opacity: clamped(frame, [SHOT_START + 24, SHOT_START + 50], [0, 1]),
          }}
        >
          One slot. The system was already warming up — for this exact post.
        </div>
      </div>

      {/* RIGHT 60% — calendar mockup */}
      <div
        style={{
          position: "absolute",
          top: 96,
          left: 760,
          width: 1064,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 18,
          }}
        >
          <div
            style={{
              fontFamily: fontFamilies.sans,
              fontSize: 22,
              fontWeight: 700,
              color: colors.glassText,
            }}
          >
            May 2026
          </div>
          {/* Countdown ring (small) */}
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <svg width="60" height="60" viewBox="0 0 60 60">
              <circle
                cx="30"
                cy="30"
                r="26"
                fill="none"
                stroke={colors.surfaceSecondary}
                strokeWidth="4"
              />
              <circle
                cx="30"
                cy="30"
                r="26"
                fill="none"
                stroke={colors.tiktokAccent}
                strokeWidth="4"
                strokeDasharray={2 * Math.PI * 26}
                strokeDashoffset={2 * Math.PI * 26 * (1 - ringProgress)}
                strokeLinecap="round"
                transform="rotate(-90 30 30)"
              />
            </svg>
            <div
              style={{
                fontFamily: fontFamilies.mono,
                fontSize: 22,
                fontWeight: 600,
                color: colors.glassText,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {formatCountdown(remainingSeconds)}
            </div>
          </div>
        </div>

        {/* Week row */}
        <div style={{ display: "flex", gap: 8 }}>
          {["MON 11", "TUE 12", "WED 13", "THU 14", "FRI 15", "SAT 16", "SUN 17"].map(
            (label, i) => (
              <CalendarCell
                key={label}
                label={label}
                highlight={i === 2 && frame >= landedFrame}
                filled={i === 0 || i === 4}
              />
            ),
          )}
        </div>

        {/* The dropped card — visually appears on the WED 13 cell */}
        <div
          style={{
            position: "absolute",
            top: 110,
            left: 168,
            transform: `translateY(${cardY + liftT * -40}px) scale(${cardScale * (1 + liftT * 0.05)})`,
            opacity: clamped(frame, [cardStart, cardStart + 8], [0, 1]),
          }}
        >
          <RippleCard padding={14} style={{ width: 240, boxShadow: "0 6px 20px rgba(0,0,0,0.10)" }}>
            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 11,
                fontWeight: 600,
                color: colors.tiktokAccent,
                textTransform: "uppercase",
                letterSpacing: "0.12em",
                marginBottom: 6,
              }}
            >
              GRWM · Beauty
            </div>
            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 14,
                fontWeight: 600,
                color: colors.glassText,
              }}
            >
              Wed 10:00 AM
            </div>
            <div
              style={{
                marginTop: 8,
                fontSize: 12,
                color: colors.glassTextMuted,
              }}
            >
              draft → scheduled
            </div>
          </RippleCard>

          {/* Warmup chip below card */}
          {frame >= chipStart && (
            <div
              style={{
                marginTop: 12,
                opacity: chipOpacity,
                transform: `scale(${interpolate(chipScale, [0, 1], [0.9, 1]) * chipPulse})`,
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                background: `${colors.success}14`,
                color: colors.success,
                padding: "6px 12px",
                borderRadius: 999,
                fontFamily: fontFamilies.sans,
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: colors.success,
                  boxShadow: `0 0 0 4px ${colors.success}22`,
                }}
              />
              warmup in progress · {formatCountdown(Math.max(0, remainingSeconds))}
            </div>
          )}

          {/* Tooltip — the causal reveal */}
          {frame >= tooltipStart && (
            <div
              style={{
                marginTop: 12,
                opacity: tooltipOpacity,
                transform: `translateY(${tooltipY}px)`,
                background: colors.darkBackground,
                color: colors.darkForeground,
                padding: "10px 14px",
                borderRadius: 10,
                fontFamily: fontFamilies.sans,
                fontSize: 12,
                lineHeight: 1.5,
                maxWidth: 280,
                boxShadow: "0 8px 20px rgba(0,0,0,0.25)",
              }}
            >
              <strong style={{ color: colors.primaryPale }}>
                started 04:59 before this slot
              </strong>
              <br />
              <span style={{ color: colors.darkTextMuted }}>
                predicted from your posting cadence
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Browser silhouette + hearts (3C) */}
      {frame >= browserStart && (
        <div
          style={{
            position: "absolute",
            left: 760,
            top: 580,
            width: 760,
            height: 380,
            opacity: browserOpacity,
          }}
        >
          {/* Browser frame */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: colors.surface,
              border: `1px solid ${colors.glassBorder}`,
              borderRadius: 12,
              boxShadow: "0 8px 24px rgba(0,0,0,0.08)",
              overflow: "hidden",
            }}
          >
            {/* Browser chrome */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "10px 14px",
                borderBottom: `1px solid ${colors.glassBorder}`,
                background: colors.surfaceSecondary,
              }}
            >
              <div style={{ display: "flex", gap: 6 }}>
                <div style={{ width: 10, height: 10, borderRadius: 999, background: "#ff5f56" }} />
                <div style={{ width: 10, height: 10, borderRadius: 999, background: "#ffbd2e" }} />
                <div style={{ width: 10, height: 10, borderRadius: 999, background: "#27c93f" }} />
              </div>
              <div
                style={{
                  marginLeft: 12,
                  background: "#fff",
                  border: `1px solid ${colors.glassBorder}`,
                  borderRadius: 8,
                  padding: "4px 12px",
                  fontFamily: fontFamilies.mono,
                  fontSize: 11,
                  color: colors.glassTextMuted,
                }}
              >
                instagram.com/explore
              </div>
            </div>
            {/* Scrolling feed */}
            <div
              style={{
                position: "absolute",
                inset: "40px 0 0 0",
                display: "grid",
                gridTemplateColumns: "1fr 1fr 1fr",
                gap: 4,
                padding: 8,
                transform: `translateY(${-((frame - browserStart) * 1.5) % 240}px)`,
              }}
            >
              {Array.from({ length: 36 }).map((_, i) => {
                // Brand-blue monochrome tiles — varied lightness instead of
                // rainbow pastel pinks/yellows so the entire frame reads brand.
                const lightness = 78 + ((i * 5) % 16);
                return (
                  <div
                    key={i}
                    style={{
                      aspectRatio: "1",
                      background: `hsl(217, ${28 + ((i * 7) % 18)}%, ${lightness}%)`,
                      borderRadius: 6,
                    }}
                  />
                );
              })}
            </div>
          </div>

          {/* Hearts flying out of browser → counter */}
          {hearts.map((h) => {
            const delay = browserStart + h * 8;
            const t = clamped(frame, [delay, delay + 30], [0, 1]);
            if (t === 0 || t === 1) return null;
            const startX = 200 + (h % 3) * 200;
            const startY = 200;
            const targetX = 880;
            const targetY = -120; // exits top of browser → counter outside
            const x = interpolate(t, [0, 1], [startX, targetX]);
            const y = interpolate(t, [0, 1], [startY, targetY]);
            const scale = interpolate(t, [0, 0.3, 1], [0.5, 1.1, 0.6]);
            const opacity = interpolate(t, [0, 0.2, 0.85, 1], [0, 1, 1, 0]);
            return (
              <div
                key={h}
                style={{
                  position: "absolute",
                  left: x,
                  top: y,
                  opacity,
                  transform: `scale(${scale})`,
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill={colors.primary}>
                  <path d="M12 21s-7-4.5-7-11a4 4 0 0 1 7-2.7A4 4 0 0 1 19 10c0 6.5-7 11-7 11z" />
                </svg>
              </div>
            );
          })}
        </div>
      )}

      {/* Live warmup counter on top-right corner */}
      {frame >= browserStart && (
        <div
          style={{
            position: "absolute",
            top: 280,
            left: 1620,
            display: "flex",
            flexDirection: "column",
            gap: 10,
            opacity: browserOpacity,
          }}
        >
          {[
            { label: "likes", value: Math.min(47, Math.floor((frame - browserStart) * 1.0)), color: colors.primary },
            { label: "scrolls", value: Math.min(312, Math.floor((frame - browserStart) * 6)), color: colors.tiktokAccent },
            { label: "watches", value: Math.min(18, Math.floor((frame - browserStart) * 0.4)), color: colors.warning },
          ].map((row) => (
            <div
              key={row.label}
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 8,
                fontFamily: fontFamilies.sans,
              }}
            >
              <span style={{ color: row.color, fontWeight: 700, fontSize: 22, fontVariantNumeric: "tabular-nums" }}>
                +{row.value}
              </span>
              <span style={{ color: colors.glassTextMuted, fontSize: 12 }}>{row.label}</span>
            </div>
          ))}
        </div>
      )}
    </AbsoluteFill>
  );
};
