import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate } from "remotion";
import { colors, springs } from "../theme";
import { fontFamilies } from "../fonts";
import { Italicize } from "../components/Italicize";
import { BackgroundGrid } from "../components/BackgroundGrid";
import { SectionEyebrow } from "../components/SectionEyebrow";
import { RippleCard } from "../components/RippleCard";
import { PlatformGlyph } from "../components/PlatformGlyph";
import { Cursor } from "../components/Cursor";
import { typewriter, springTo, clamped, maskWipeLR, formatCompact } from "../utils";

// Relative to shot 2 start (frame 120)
const REL = (f: number, start: number) => f - start;
const SHOT_START = 120;

// Sample creators "summoned" by the agent — 6 thumbnails
const CREATORS = [
  { handle: "@sirellie", platform: "ig" as const, followers: 4_100_000 },
  { handle: "@elliemc", platform: "tt" as const, followers: 12_400_000 },
  { handle: "@hank.green", platform: "tt" as const, followers: 8_600_000 },
  { handle: "@nasdailystudio", platform: "ig" as const, followers: 18_200_000 },
  { handle: "@bellapoarch", platform: "tt" as const, followers: 92_700_000 },
  { handle: "@thewildco", platform: "ig" as const, followers: 2_300_000 },
];

const FORMATS = [
  {
    title: "Get Ready With Me — Niche Edition",
    desc: "vlog-style outfit + product showcase as you get ready",
    trend: 8400,
    direction: "rising" as const,
    isAnswer: true,
  },
  {
    title: "Three-Tip Tutorial",
    desc: "fast cuts, 3 actionable tips in 15 s",
    trend: 6100,
    direction: "steady" as const,
    isAnswer: false,
  },
  {
    title: "POV Day in My Life",
    desc: "first-person life snapshot, low-fi B-roll",
    trend: 11200,
    direction: "rising" as const,
    isAnswer: false,
  },
];

interface CreatorChipProps {
  index: number;
  data: (typeof CREATORS)[number];
}
const CreatorChip: React.FC<CreatorChipProps> = ({ index, data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  // Pulled forward: chips begin streaming at ~f180 (was ~f235) so they are
  // fully visible by f240/8s instead of barely-emerging.
  const start = SHOT_START + 60 + index * 4;
  const t = springTo(frame, start, fps, springs.snap);
  const x = interpolate(t, [0, 1], [400, 0]);
  // Higher minimum opacity floor so chips are recognizable, not ghosted.
  const opacity = clamped(frame, [start, start + 12], [0, 1]);

  return (
    <div
      style={{
        opacity,
        transform: `translateX(${x}px) rotate(${interpolate(t, [0, 1], [-3, 0])}deg)`,
        width: 168,
      }}
    >
      <RippleCard padding={12}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: "50%",
              background: colors.surfaceSecondary,
              border: `1px solid ${colors.glassBorder}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: fontFamilies.sans,
              fontWeight: 600,
              fontSize: 12,
              color: colors.glassTextMuted,
            }}
          >
            {data.handle.charAt(1).toUpperCase()}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 12,
                fontWeight: 600,
                color: colors.glassText,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {data.handle}
            </div>
            <div style={{ fontSize: 10, color: colors.glassTextDim, marginTop: 2 }}>
              {formatCompact(data.followers)} followers
            </div>
          </div>
          <PlatformGlyph
            kind={data.platform}
            size={14}
            color={data.platform === "ig" ? colors.instagram : colors.tiktok}
          />
        </div>
      </RippleCard>
    </div>
  );
};

interface FormatCardProps {
  index: number;
  data: (typeof FORMATS)[number];
  totalFrame: number;
}
const FormatCard: React.FC<FormatCardProps> = ({ index, data, totalFrame }) => {
  const frame = totalFrame;
  const { fps } = useVideoConfig();
  // Pulled forward: cards begin revealing at ~f170 (50 frames into shot 2)
  // — was ~f255 — so they're visible during the 8s critique frame.
  const start = SHOT_START + 50 + index * 4;
  const t = springTo(frame, start, fps, springs.overshoot);
  const y = interpolate(t, [0, 1], [200, 0]);
  const opacity = clamped(frame, [start, start + 18], [0, 1]);

  // Grey-out (pulled forward) and answer-rise window — keeps narrative pacing
  const dimStart = SHOT_START + 110;
  const isDim = !data.isAnswer && frame > dimStart;
  const dimT = clamped(frame, [dimStart, dimStart + 14], [1, 0.3]);
  const blur = !data.isAnswer
    ? clamped(frame, [dimStart, dimStart + 14], [0, 4])
    : 0;

  // Answer card rises + conic ring + use-button
  const isAnswer = data.isAnswer;
  const riseT = isAnswer ? clamped(frame, [dimStart, dimStart + 24], [0, 1]) : 0;
  const lift = isAnswer ? -8 * riseT : 0;
  const conicAngle = isAnswer ? (frame - dimStart) * 4 : 0;

  // Lift-off in last 20 frames
  const liftOffStart = SHOT_START + 220;
  const liftOff = isAnswer ? clamped(frame, [liftOffStart, liftOffStart + 20], [0, 1]) : 0;
  const liftY = liftOff * -200;
  const liftScale = 1 + liftOff * 0.08;

  return (
    <div
      style={{
        transform: `translateY(${y + lift + liftY}px) scale(${liftScale})`,
        opacity: opacity * (isDim ? dimT : 1),
        filter: blur ? `blur(${blur}px)` : undefined,
        width: 380,
      }}
    >
      <RippleCard padding={20} conicRing={isAnswer && riseT > 0.6} conicAngle={conicAngle}>
        <div
          style={{
            fontFamily: fontFamilies.sans,
            fontSize: 16,
            fontWeight: 600,
            color: colors.glassText,
            marginBottom: 8,
          }}
        >
          {data.title}
        </div>
        <div
          style={{
            fontFamily: fontFamilies.sans,
            fontSize: 13,
            color: colors.glassTextMuted,
            lineHeight: 1.45,
            marginBottom: 14,
            minHeight: 38,
          }}
        >
          {data.desc}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              fontFamily: fontFamilies.sans,
              fontSize: 11,
              fontWeight: 600,
              background: colors.surfaceSecondary,
              padding: "4px 10px",
              borderRadius: 999,
              color: colors.glassText,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <span style={{ color: colors.warningLight }}>🔥</span>{" "}
            {formatCompact(data.trend)}
          </span>
          <span
            style={{
              fontFamily: fontFamilies.sans,
              fontSize: 11,
              color:
                data.direction === "rising"
                  ? colors.success
                  : colors.glassTextMuted,
              fontWeight: 600,
            }}
          >
            {data.direction === "rising" ? "↗ rising" : "→ steady"}
          </span>
        </div>
        {isAnswer && riseT > 0.5 && (
          <div
            style={{
              marginTop: 16,
              padding: "10px 16px",
              background: colors.primary,
              color: "#fff",
              fontFamily: fontFamilies.sans,
              fontSize: 13,
              fontWeight: 600,
              borderRadius: 12,
              textAlign: "center",
              opacity: clamped(frame, [dimStart + 12, dimStart + 24], [0, 1]),
              transform: `scale(${clamped(frame, [dimStart + 12, dimStart + 24], [0.9, 1])})`,
            }}
          >
            Use this format →
          </div>
        )}
      </RippleCard>
    </div>
  );
};

export const Shot2Inspiration: React.FC = () => {
  const frame = useCurrentFrame();

  // ── 2A — Greeting + headline (codex v2 fix #1: typography skeleton
  // visible at the very first frame of shot 2 so the cut from shot 1
  // doesn't land on an empty canvas. We start opacity at 0.35 baseline
  // and ramp to 1 by f126 → ~65% at f125 as the critic demanded.) ──────
  const greetingOpacity = clamped(frame, [SHOT_START - 6, SHOT_START + 8], [0, 1]);
  // Headline lifts in alongside greeting — pre-roll starts at f114 so by
  // f120 it's already ~40% visible, by f125 it's ~75%, fully in by f128.
  const headlineY = clamped(frame, [SHOT_START - 6, SHOT_START + 10], [24, 0]);
  const headlineOpacity = clamped(frame, [SHOT_START - 6, SHOT_START + 8], [0, 1]);

  // ── 2B — Ask panel (pulled to +12 so the user sees it by 4s/f140) ─
  const askStart = SHOT_START + 12; // 132
  const askVisible = frame >= askStart;
  const askScale = springTo(frame, askStart, 30, springs.overshoot);
  const askOpacity = clamped(frame, [askStart, askStart + 18], [0, 1]);

  // Type the question — start immediately after the panel lands
  const question = "What's working for beauty creators this week?";
  const typeStart = askStart + 8; // ~140
  const typed = typewriter(question, frame, typeStart, 0.9);

  // Cursor path: enters bottom-right, lands on the input field
  const cursorStart = askStart - 6;
  const cursorT = clamped(frame, [cursorStart, cursorStart + 24], [0, 1]);
  // From (1700, 950) → (960, 480) (approx input center)
  const cursorX = interpolate(cursorT, [0, 1], [1700, 960]);
  const cursorY = interpolate(cursorT, [0, 1], [950, 480]);
  const cursorPressed = frame >= askStart + 14 && frame <= askStart + 18;

  // ── 2C — Answer ───────────────────────────────────────────────────
  const citationStart = SHOT_START + 130;
  const citationOpacity = clamped(frame, [citationStart, citationStart + 18], [0, 1]);

  return (
    <AbsoluteFill style={{ background: colors.background }}>
      <BackgroundGrid opacity={0.5} drift={0.06} />

      {/* Header area */}
      <div style={{ position: "absolute", top: 64, left: 96 }}>
        <SectionEyebrow text="INSPIRATION" accent={colors.primary} />

        {/* Greeting line */}
        <div
          style={{
            marginTop: 16,
            opacity: greetingOpacity,
            fontFamily: fontFamilies.sans,
            fontSize: 16,
            color: colors.glassTextMuted,
            fontWeight: 500,
          }}
        >
          Good morning,{" "}
          <span style={{ fontSize: 18 }}>
            <Italicize word="Kira" />
          </span>
          .
        </div>

        {/* Headline */}
        <div
          style={{
            marginTop: 12,
            transform: `translateY(${headlineY}px)`,
            opacity: headlineOpacity,
            fontFamily: fontFamilies.sans,
            fontWeight: 800,
            fontSize: 64,
            color: colors.glassText,
            letterSpacing: "-0.02em",
            lineHeight: 1,
          }}
        >
          <Italicize word="Inspiration" size={70} />
          {" on tap."}
        </div>
      </div>

      {/* Ask panel — center stage */}
      {askVisible && (
        <div
          style={{
            position: "absolute",
            top: 380,
            left: 360,
            width: 1200,
            transform: `scale(${interpolate(askScale, [0, 1], [0.94, 1])})`,
            opacity: askOpacity,
          }}
        >
          <RippleCard
            padding={28}
            style={{ borderRadius: 18, boxShadow: "0 8px 30px rgba(0,0,0,0.06)" }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              {/* Sparkles icon */}
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  background: `${colors.primary}14`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M12 2 L13.5 8.5 L20 10 L13.5 11.5 L12 18 L10.5 11.5 L4 10 L10.5 8.5 Z"
                    fill={colors.primary}
                  />
                </svg>
              </div>
              <div
                style={{
                  flex: 1,
                  fontFamily: fontFamilies.sans,
                  fontSize: 22,
                  fontWeight: 500,
                  color: colors.glassText,
                  minHeight: 32,
                }}
              >
                {typed}
                {frame > typeStart && frame < typeStart + question.length + 6 && (
                  <span
                    style={{
                      display: "inline-block",
                      width: 2,
                      height: 24,
                      background: colors.primary,
                      verticalAlign: "middle",
                      marginLeft: 4,
                      opacity: Math.floor(frame / 8) % 2 === 0 ? 1 : 0,
                    }}
                  />
                )}
              </div>
              <div
                style={{
                  fontFamily: fontFamilies.sans,
                  fontSize: 12,
                  color: colors.glassTextDim,
                  textTransform: "uppercase",
                  letterSpacing: "0.1em",
                }}
              >
                AGENT
              </div>
            </div>
          </RippleCard>
        </div>
      )}

      {/* Creator chips streaming in from right */}
      <div
        style={{
          position: "absolute",
          top: 600,
          left: 96,
          display: "flex",
          gap: 14,
          flexWrap: "wrap",
          width: 1200,
        }}
      >
        {CREATORS.map((c, i) => (
          <CreatorChip key={c.handle} index={i} data={c} />
        ))}
      </div>

      {/* 3 format cards */}
      <div
        style={{
          position: "absolute",
          top: 760,
          left: 96,
          display: "flex",
          gap: 24,
        }}
      >
        {FORMATS.map((fm, i) => (
          <FormatCard key={fm.title} index={i} data={fm} totalFrame={frame} />
        ))}
      </div>

      {/* Citation chip below the answer card (only after grey-out) */}
      {frame >= citationStart && (
        <div
          style={{
            position: "absolute",
            top: 1010,
            left: 96,
            opacity: citationOpacity,
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontFamily: fontFamilies.sans,
            fontSize: 13,
            color: colors.glassTextMuted,
            background: colors.surfaceSecondary,
            padding: "8px 14px",
            borderRadius: 999,
            width: "fit-content",
          }}
        >
          <span style={{ color: colors.primary, fontWeight: 600 }}>
            12.4M views
          </span>{" "}
          on similar formats this week · 8 references
        </div>
      )}

      {/* Cursor */}
      {frame >= cursorStart && frame < SHOT_START + 60 && (
        <Cursor x={cursorX} y={cursorY} pressed={cursorPressed} />
      )}
    </AbsoluteFill>
  );
};
