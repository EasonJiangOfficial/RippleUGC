import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate } from "remotion";
import { colors, springs } from "../theme";
import { fontFamilies } from "../fonts";
import { Italicize } from "../components/Italicize";
import { BackgroundGrid } from "../components/BackgroundGrid";
import { SectionEyebrow } from "../components/SectionEyebrow";
import { RippleCard } from "../components/RippleCard";
import { PlatformGlyph } from "../components/PlatformGlyph";
import { springTo, clamped } from "../utils";

const SHOT_START = 600;

type Status = "scheduled" | "publishing" | "live";

const StatusPill: React.FC<{ status: Status; flipProgress: number }> = ({
  status,
  flipProgress,
}) => {
  const config = {
    scheduled: { text: "scheduled", color: colors.glassTextDim, bg: colors.surfaceSecondary, dot: colors.glassTextDim },
    publishing: { text: "publishing…", color: colors.warning, bg: `${colors.warning}14`, dot: colors.warning },
    live: { text: "live", color: colors.success, bg: `${colors.success}14`, dot: colors.success },
  }[status];

  return (
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        background: config.bg,
        color: config.color,
        padding: "5px 12px",
        borderRadius: 999,
        fontFamily: fontFamilies.sans,
        fontWeight: 600,
        fontSize: 12,
        transform: `perspective(400px) rotateX(${(1 - flipProgress) * 90}deg)`,
        opacity: flipProgress,
        backfaceVisibility: "hidden",
      }}
    >
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: "50%",
          background: config.dot,
          boxShadow: status === "live" ? `0 0 0 4px ${colors.success}22` : undefined,
        }}
      />
      {config.text}
    </div>
  );
};

interface PlatformPostProps {
  index: number; // 0 = ig, 1 = tt, 2 = yt
  centerX: number;
  centerY: number;
}
const PlatformPost: React.FC<PlatformPostProps> = ({ index, centerX, centerY }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Each card splits from center and travels to its target. Pulled forward
  // so trio is visible by f640. Smaller per-card stagger (8 frames) so the
  // mid-fan-out frame isn't dominated by a single floating card.
  const splitStart = SHOT_START + 6; // = 606
  const t = springTo(frame, splitStart + index * 8, fps, springs.overshoot);
  // Source: center of screen
  const sourceX = 960;
  const sourceY = 540;
  // Travel
  const x = interpolate(t, [0, 1], [sourceX, centerX]);
  const y = interpolate(t, [0, 1], [sourceY, centerY]);

  // Taffy stretch (frame 80–90 of shot)
  const stretchFrame = SHOT_START + 22;
  const stretch =
    frame >= stretchFrame && frame <= stretchFrame + 10
      ? 1 + (1 - Math.abs(frame - stretchFrame - 5) / 5) * 0.35
      : 1;

  // Pill cascade — pulled forward so status flips before audio cues
  const pillStart = SHOT_START + 36;
  const pillStagger = index * 8;
  // Phase 1: scheduled (60 → 80) ; flip ; publishing (80 → 100) ; flip ; live (100+)
  const localPill = frame - pillStart - pillStagger;
  let status: Status = "scheduled";
  let flipProgress = 1;
  if (localPill < 0) {
    flipProgress = 0;
    status = "scheduled";
  } else if (localPill < 12) {
    status = "scheduled";
    flipProgress = clamped(localPill, [0, 6], [0, 1]);
  } else if (localPill < 24) {
    status = "publishing";
    flipProgress = clamped(localPill - 12, [0, 12], [0, 1]);
  } else if (localPill < 36) {
    status = "publishing";
    flipProgress = 1;
  } else if (localPill < 48) {
    status = "live";
    flipProgress = clamped(localPill - 36, [0, 12], [0, 1]);
  } else {
    status = "live";
    flipProgress = 1;
  }

  // Camera pullback to calendar (frame 210–230 of shot)
  const pullbackStart = SHOT_START + 210;
  const pullback = clamped(frame, [pullbackStart, pullbackStart + 20], [0, 1]);
  const pullScale = interpolate(pullback, [0, 1], [1, 0.4]);
  // Slot positions on the calendar grid (overlay)
  const calX = [560 + index * 220];
  const calY = [880];
  const calXVal = calX[0];
  const calYVal = calY[0];
  const liveX = interpolate(pullback, [0, 1], [centerX, calXVal]);
  const liveY = interpolate(pullback, [0, 1], [centerY, calYVal]);

  // Card dimensions (each platform has its own aspect — larger so the
  // platform badge can be a real trust signal, not a tiny chip)
  const w = index === 0 ? 280 : 240;
  const h = index === 0 ? 360 : 420;

  // Per platform: brand-blue gradient body + native platform color JUST on
  // the badge so viewers can still recognize IG/TT/YT. (Critique fix #3)
  const platformColors = [colors.instagram, colors.tiktok, colors.youtube];
  const platformLabels = ["Instagram", "TikTok", "YouTube"];
  const kinds = ["ig", "tt", "yt"] as const;

  // Per-platform "post" data — codex v2 fix #2: blue placeholder rectangles
  // become real-looking posts with duration pill, ticking view count,
  // caption snippet, and engagement stats row.
  const postData = [
    {
      duration: "0:08",
      viewsBase: 2300,
      caption: "trying the viral routine for 7 days ✨",
      hearts: 412,
      comments: 38,
    },
    {
      duration: "0:15",
      viewsBase: 4800,
      caption: "watch til the end — this changed my GRWM 🤍",
      hearts: 920,
      comments: 71,
    },
    {
      duration: "0:22",
      viewsBase: 8100,
      caption: "the only beauty stack that actually works",
      hearts: 1640,
      comments: 124,
    },
  ][index];

  // View counter ticks up over ~60 frames after the card lands "live"
  const viewsStart = pillStart + pillStagger + 36; // after status flips to LIVE
  const viewsT = clamped(frame, [viewsStart, viewsStart + 60], [0, 1]);
  const liveViews = Math.round(postData.viewsBase * (0.6 + viewsT * 0.4));

  // Subtle per-card hue offset within the blue family — keeps the trio
  // distinguishable but undeniably brand.
  const blueGradients = [
    `linear-gradient(135deg, #2563eb, #93c5fd)`,
    `linear-gradient(135deg, #1d4ed8, #60a5fa)`,
    `linear-gradient(135deg, #2563eb, #bfdbfe)`,
  ];

  // Formatted view count (e.g., 2.3k, 4.8k)
  const formatViews = (n: number): string =>
    n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;

  return (
    <div
      style={{
        position: "absolute",
        left: liveX - w / 2,
        top: liveY - h / 2,
        width: w,
        height: h,
        transform: `scale(${(stretch * pullScale).toFixed(4)})`,
        transformOrigin: "center",
        opacity: clamped(frame, [splitStart - 6, splitStart + 4], [0, 1]),
      }}
    >
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          borderRadius: 16,
          background: colors.surface,
          border: `1px solid ${colors.glassBorder}`,
          overflow: "hidden",
          boxShadow: "0 12px 32px rgba(37,99,235,0.18)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Platform badge — large, native platform color so it reads as
            a real platform handoff (codex critique pragmatic fix) */}
        <div
          style={{
            position: "absolute",
            top: 10,
            left: 10,
            zIndex: 5,
            background: "#ffffff",
            borderRadius: 10,
            padding: "6px 11px",
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontFamily: fontFamilies.sans,
            fontSize: 13,
            fontWeight: 700,
            color: platformColors[index],
            boxShadow: "0 4px 12px rgba(0,0,0,0.12)",
          }}
        >
          <PlatformGlyph kind={kinds[index]} size={20} color={platformColors[index]} />
          {platformLabels[index]}
        </div>

        {/* Thumbnail rectangle — ~70% of card body, with a play triangle
            and duration pill. This is the "real post" visual instead of
            a flat blue rectangle. */}
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "68%",
            background: blueGradients[index],
            overflow: "hidden",
          }}
        >
          {/* Dotted-grid texture overlay so the thumbnail reads as a real
              video preview rather than a solid swatch */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              backgroundImage:
                "radial-gradient(rgba(255,255,255,0.18) 1px, transparent 1px)",
              backgroundSize: "12px 12px",
              opacity: 0.7,
            }}
          />
          {/* Soft vignette */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              background:
                "linear-gradient(180deg, rgba(0,0,0,0) 40%, rgba(0,0,0,0.32) 100%)",
            }}
          />
          {/* Center play triangle */}
          <div
            style={{
              position: "absolute",
              top: "50%",
              left: "50%",
              transform: "translate(-50%, -50%)",
              width: 56,
              height: 56,
              borderRadius: "50%",
              background: "rgba(255,255,255,0.95)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: "0 6px 18px rgba(0,0,0,0.22)",
            }}
          >
            <div
              style={{
                width: 0,
                height: 0,
                marginLeft: 5,
                borderLeft: `14px solid ${platformColors[index]}`,
                borderTop: "9px solid transparent",
                borderBottom: "9px solid transparent",
              }}
            />
          </div>
          {/* Duration pill — bottom-left */}
          <div
            style={{
              position: "absolute",
              bottom: 10,
              left: 10,
              background: "rgba(0,0,0,0.65)",
              color: "#fff",
              fontFamily: fontFamilies.mono,
              fontSize: 11,
              fontWeight: 600,
              padding: "3px 8px",
              borderRadius: 6,
              letterSpacing: "0.02em",
            }}
          >
            {postData.duration}
          </div>
          {/* View counter ticker — bottom-right */}
          <div
            style={{
              position: "absolute",
              bottom: 10,
              right: 10,
              background: "rgba(0,0,0,0.65)",
              color: "#fff",
              fontFamily: fontFamilies.sans,
              fontSize: 11,
              fontWeight: 600,
              padding: "3px 8px",
              borderRadius: 6,
              display: "flex",
              alignItems: "center",
              gap: 4,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none">
              <path
                d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"
                stroke="#fff"
                strokeWidth="2"
              />
              <circle cx="12" cy="12" r="3" fill="#fff" />
            </svg>
            {formatViews(liveViews)}
          </div>
        </div>

        {/* Bottom info row — caption snippet + stats */}
        <div
          style={{
            flex: 1,
            padding: "10px 14px",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          {/* Caption */}
          <div
            style={{
              fontFamily: fontFamilies.sans,
              fontSize: 12,
              fontWeight: 500,
              color: colors.glassText,
              lineHeight: 1.35,
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            <span
              style={{
                color: colors.primary,
                fontWeight: 700,
                marginRight: 4,
              }}
            >
              @kira.studio
            </span>
            {postData.caption}
          </div>
          {/* Stats row */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              marginTop: 8,
              fontFamily: fontFamilies.sans,
              fontSize: 11,
              fontWeight: 600,
              color: colors.glassTextMuted,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <span style={{ color: colors.instagram, fontSize: 12 }}>♥</span>
              {formatViews(postData.hearts)}
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
                <path
                  d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {postData.comments}
            </span>
          </div>
        </div>
      </div>

      {/* Status pill (under the card, not scaled with pullback) */}
      {pullback < 0.5 && (
        <div style={{ marginTop: 14, textAlign: "center" }}>
          <StatusPill status={status} flipProgress={flipProgress} />
        </div>
      )}
    </div>
  );
};

export const Shot4Publish: React.FC = () => {
  const frame = useCurrentFrame();

  // ── Headline (lands within first ~20 frames) ─────────────────────
  const headlineY = clamped(frame, [SHOT_START, SHOT_START + 20], [40, 0]);
  const headlineOpacity = clamped(frame, [SHOT_START, SHOT_START + 20], [0, 1]);

  // ── Parent video (the one being uploaded — center pre-split) ──────
  const parentFadeOut = clamped(frame, [SHOT_START + 4, SHOT_START + 22], [1, 0]);

  // ── Reach spike chart (pulled forward so chart lives ≥4s on screen)
  const chartStart = SHOT_START + 90; // 690
  const chartOpacity = clamped(frame, [chartStart, chartStart + 18], [0, 1]);
  // Line draws left to right over 30 frames
  const lineProgress = clamped(frame, [chartStart, chartStart + 30], [0, 1]);
  // Spike at frame chartStart + 30
  const spikePoint = clamped(frame, [chartStart + 30, chartStart + 48], [0, 1]);
  // Callout
  const calloutOpacity = clamped(frame, [chartStart + 40, chartStart + 60], [0, 1]);
  const calloutX = interpolate(
    clamped(frame, [chartStart + 40, chartStart + 60], [0, 1]),
    [0, 1],
    [40, 0],
  );

  return (
    <AbsoluteFill style={{ background: colors.background }}>
      <BackgroundGrid opacity={0.4} drift={0.06} />

      {/* Headline */}
      <div style={{ position: "absolute", top: 96, left: 96 }}>
        <SectionEyebrow text="PUBLISHING" accent={colors.primary} />
        <div
          style={{
            marginTop: 16,
            fontFamily: fontFamilies.sans,
            fontWeight: 800,
            fontSize: 96,
            color: colors.glassText,
            letterSpacing: "-0.025em",
            lineHeight: 1,
            opacity: headlineOpacity,
            transform: `translateY(${headlineY}px)`,
          }}
        >
          Publish <Italicize word="everywhere" size={108} />.
        </div>
      </div>

      {/* Parent video at center (fades when split begins) — brand blue */}
      <div
        style={{
          position: "absolute",
          left: 960 - 96,
          top: 420,
          width: 192,
          height: 342,
          background: `linear-gradient(135deg, ${colors.primary}, ${colors.primaryPale})`,
          borderRadius: 14,
          border: `1px solid ${colors.glassBorder}`,
          opacity: parentFadeOut,
          boxShadow: "0 12px 32px rgba(37,99,235,0.20)",
        }}
      />

      {/* 3 platform posts that split from center */}
      <PlatformPost index={0} centerX={420} centerY={620} />
      <PlatformPost index={1} centerX={960} centerY={620} />
      <PlatformPost index={2} centerX={1500} centerY={620} />

      {/* Reach spike chart at bottom — appears at frame 720 */}
      {frame >= chartStart && (
        <div
          style={{
            position: "absolute",
            bottom: 60,
            left: 96,
            right: 96,
            opacity: chartOpacity,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              marginBottom: 10,
              fontFamily: fontFamilies.sans,
            }}
          >
            <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: "0.14em", textTransform: "uppercase", color: colors.glassTextMuted }}>
              REACH · LIVE
            </span>
          </div>
          {/* Chart svg */}
          <svg
            width="100%"
            height="180"
            viewBox="0 0 1700 180"
            preserveAspectRatio="none"
            style={{ display: "block" }}
          >
            {/* Axis */}
            <line x1="0" y1="160" x2="1700" y2="160" stroke={colors.glassBorder} strokeWidth="1" />
            {/* Baseline (faint) */}
            <line x1="0" y1="120" x2="1700" y2="120" stroke={colors.glassBorder} strokeDasharray="3 6" strokeWidth="1" />
            {/* Line path: baseline trickle, then SPIKE at 60% width */}
            {/* The line draws left to right via stroke-dashoffset */}
            <path
              d="M 0 130 Q 200 128 400 125 T 800 120 T 1020 110 L 1080 30 L 1140 38 T 1400 60 T 1700 70"
              fill="none"
              stroke={colors.success}
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray="2200"
              strokeDashoffset={2200 * (1 - lineProgress)}
            />
            {/* Spike highlight dot */}
            {spikePoint > 0 && (
              <>
                <circle
                  cx="1080"
                  cy="30"
                  r={6 + spikePoint * 4}
                  fill={colors.success}
                  opacity={interpolate(spikePoint, [0, 1], [0.3, 1])}
                />
                <circle
                  cx="1080"
                  cy="30"
                  r={18 + spikePoint * 12}
                  fill="none"
                  stroke={colors.success}
                  strokeWidth="2"
                  opacity={interpolate(spikePoint, [0, 1], [0.6, 0])}
                />
              </>
            )}
          </svg>

          {/* Callout — points back to warmup */}
          {frame >= chartStart + 40 && (
            <div
              style={{
                position: "absolute",
                top: 0,
                right: 60,
                opacity: calloutOpacity,
                transform: `translateX(${calloutX}px)`,
                display: "flex",
                alignItems: "center",
                gap: 10,
                background: colors.surface,
                border: `1px solid ${colors.success}`,
                borderRadius: 12,
                padding: "10px 16px",
                boxShadow: `0 8px 20px ${colors.success}22`,
              }}
            >
              <div style={{ color: colors.success, fontSize: 24, fontWeight: 800, fontFamily: fontFamilies.sans, fontVariantNumeric: "tabular-nums" }}>
                4.2×
              </div>
              <div>
                <div style={{ fontFamily: fontFamilies.sans, fontSize: 14, fontWeight: 600, color: colors.glassText }}>
                  initial reach
                </div>
                <div style={{ fontFamily: fontFamilies.sans, fontSize: 12, color: colors.glassTextMuted }}>
                  ← warmup paying off
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </AbsoluteFill>
  );
};
