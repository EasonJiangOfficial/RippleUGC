import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate } from "remotion";
import { colors, springs } from "../theme";
import { fontFamilies } from "../fonts";
import { Italicize } from "../components/Italicize";
import { BackgroundGrid } from "../components/BackgroundGrid";
import { springTo, clamped, maskWipeLR } from "../utils";

const SHOT_START = 1590;

export const Shot7Outro: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // DESIGN DECISION: Shot 7 (and Shot 1) use the dark canvas as cinematic
  // bookends. The CTA must still be unmistakably visible — pulled from
  // SHOT_START + 145 (codex critique: arrived at f1735, only 5 frames before
  // video end) to SHOT_START + 75 so it has ≥75 frames of dwell time.

  // ── URL → wordmark morph (compressed) ─────────────────────────────
  const morphStart = SHOT_START;
  const morphEnd = SHOT_START + 18;
  const morphT = clamped(frame, [morphStart, morphEnd], [0, 1]);
  const urlOpacity = clamped(morphT, [0, 0.6], [1, 0]);
  const wordmarkOpacity = clamped(morphT, [0.4, 1], [0, 1]);

  // ── Wordmark assemble (pulled earlier) ────────────────────────────
  const wmStart = SHOT_START + 18;
  const rippleProgress = clamped(frame, [wmStart, wmStart + 24], [0, 1]);
  const ugcStart = wmStart + 24;
  const ugcT = springTo(frame, ugcStart, fps, { damping: 14, stiffness: 280 });
  const ugcOpacity = clamped(frame, [ugcStart, ugcStart + 12], [0, 1]);
  const ugcScale = interpolate(ugcT, [0, 1], [0.7, 1]);
  const ugcBlur = interpolate(ugcT, [0, 1], [12, 0]);

  // ── Tagline (pulled earlier) ──────────────────────────────────────
  const taglineStart = SHOT_START + 48;
  const taglineOpacity = clamped(frame, [taglineStart, taglineStart + 14], [0, 1]);
  const taglineY = interpolate(
    clamped(frame, [taglineStart, taglineStart + 14], [0, 1]),
    [0, 1],
    [18, 0],
  );

  // ── URL chip (pulled earlier) ─────────────────────────────────────
  const urlChipStart = SHOT_START + 60;
  const urlChipOpacity = clamped(frame, [urlChipStart, urlChipStart + 12], [0, 1]);
  const urlUnderline = clamped(frame, [urlChipStart + 6, urlChipStart + 22], [0, 1]);

  // ── CTA button (codex v2 fix #4: pulled from +75 to +60, giving the
  // CTA ~30 frames more dwell time before the video ends at f1740) ────
  const ctaStart = SHOT_START + 60;
  const ctaOpacity = clamped(frame, [ctaStart, ctaStart + 10], [0, 1]);
  const ctaT = springTo(frame, ctaStart, fps, springs.snap);
  // Arrow nudge — perpetual gentle pulse
  const arrowNudge = Math.sin(frame * 0.18) * 4;

  // ── Recap thumbnail strip (bottom-left, frames 1860 in v1 → here 1590-1610) ──
  // Subtle 30 frames of flash of past shots
  const recapStart = SHOT_START;
  const recapOpacity = clamped(frame, [recapStart, recapStart + 20], [0, 0.35]);

  return (
    <AbsoluteFill style={{ background: colors.darkBackground }}>
      <BackgroundGrid dark opacity={0.4} drift={0.04} />

      {/* Recap thumbnails strip — all brand-blue monochrome */}
      <div
        style={{
          position: "absolute",
          bottom: 40,
          left: 96,
          display: "flex",
          gap: 6,
          opacity: recapOpacity,
        }}
      >
        {[
          colors.primary,
          colors.primaryLight,
          colors.primaryPale,
          colors.primaryHover,
          colors.primaryLight,
          colors.primary,
        ].map((c, i) => (
          <div
            key={i}
            style={{
              width: 76,
              height: 44,
              borderRadius: 6,
              background: `linear-gradient(135deg, ${c}88, ${c}33)`,
              border: "1px solid rgba(255,255,255,0.08)",
              filter: "blur(1.5px)",
            }}
          />
        ))}
      </div>

      {/* URL pre-morph (only visible at start) */}
      {urlOpacity > 0 && (
        <div
          style={{
            position: "absolute",
            top: "50%",
            left: "50%",
            transform: `translate(-50%, -50%) scale(${0.7 + morphT * 0.3})`,
            opacity: urlOpacity,
            fontFamily: fontFamilies.mono,
            fontSize: 56,
            fontWeight: 600,
            color: colors.primaryLight,
            letterSpacing: "-0.02em",
          }}
        >
          kira.ripplesite.app
        </div>
      )}

      {/* Wordmark */}
      <div
        style={{
          position: "absolute",
          top: "42%",
          left: 0,
          right: 0,
          textAlign: "center",
          opacity: wordmarkOpacity,
          display: "flex",
          alignItems: "baseline",
          justifyContent: "center",
          gap: 0,
        }}
      >
        {/* "Ripple" — Caslon italic shimmer, mask-wipe per letter */}
        <span
          style={{
            display: "inline-block",
            clipPath: maskWipeLR(rippleProgress),
            WebkitClipPath: maskWipeLR(rippleProgress),
            paddingRight: 12,
          }}
        >
          <span style={{ fontSize: 220 }}>
            <Italicize word="Ripple" size={220} />
          </span>
        </span>
        {/* "UGC" */}
        <span
          style={{
            fontFamily: fontFamilies.sans,
            fontWeight: 800,
            fontSize: 220,
            color: colors.darkForeground,
            letterSpacing: "-0.04em",
            opacity: ugcOpacity,
            transform: `scale(${ugcScale})`,
            filter: `blur(${ugcBlur}px)`,
            display: "inline-block",
            lineHeight: 1,
          }}
        >
          UGC
        </span>
      </div>

      {/* Tagline */}
      <div
        style={{
          position: "absolute",
          top: "68%",
          left: 0,
          right: 0,
          textAlign: "center",
          opacity: taglineOpacity,
          transform: `translateY(${taglineY}px)`,
          fontFamily: fontFamilies.sans,
          fontSize: 22,
          color: colors.darkTextMuted,
          fontWeight: 500,
          letterSpacing: "0.005em",
        }}
      >
        Automate your UGC. Sell your content. Get paid.
      </div>

      {/* URL chip */}
      <div
        style={{
          position: "absolute",
          top: "76%",
          left: 0,
          right: 0,
          textAlign: "center",
          opacity: urlChipOpacity,
          fontFamily: fontFamilies.sans,
          fontSize: 22,
          color: colors.darkTextMuted,
        }}
      >
        <span style={{ position: "relative", display: "inline-block" }}>
          <span style={{ color: colors.primaryLight, fontWeight: 600 }}>ripple-ugc.com</span>
          <span
            style={{
              position: "absolute",
              left: 0,
              bottom: -4,
              height: 2,
              background: colors.primaryLight,
              width: `${urlUnderline * 100}%`,
            }}
          />
        </span>{" "}
        · start free, no card required
      </div>

      {/* CTA button */}
      <div
        style={{
          position: "absolute",
          top: "84%",
          left: 0,
          right: 0,
          textAlign: "center",
          opacity: ctaOpacity,
          transform: `scale(${interpolate(ctaT, [0, 1], [0.92, 1])})`,
        }}
      >
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 12,
            background: colors.primary,
            color: "#fff",
            padding: "20px 36px",
            borderRadius: 16,
            fontFamily: fontFamilies.sans,
            fontSize: 22,
            fontWeight: 600,
            boxShadow: `0 12px 40px ${colors.primary}66`,
          }}
        >
          Start automating
          <span style={{ transform: `translateX(${arrowNudge}px)`, fontSize: 24 }}>→</span>
        </span>
      </div>

      {/* Top-left brand label */}
      <div
        style={{
          position: "absolute",
          top: 64,
          left: 96,
          fontFamily: fontFamilies.sans,
          fontSize: 11,
          fontWeight: 600,
          letterSpacing: "0.14em",
          textTransform: "uppercase",
          color: colors.darkTextMuted,
          opacity: wordmarkOpacity,
        }}
      >
        <span
          style={{
            display: "inline-block",
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: colors.primary,
            marginRight: 8,
            verticalAlign: "middle",
          }}
        />
        RIPPLEUGC · 2026
      </div>
    </AbsoluteFill>
  );
};
