import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate } from "remotion";
import { colors } from "../theme";
import { fontFamilies } from "../fonts";
import { Italicize } from "../components/Italicize";
import { BackgroundGrid } from "../components/BackgroundGrid";
import { typewriter, springTo, clamped } from "../utils";

const RIPPLE_LABEL = "RIPPLEUGC";
const KIRA_LABEL = "featuring @kira.studio · beauty creator";

const LINE1 = "What if your UGC";
const LINE2 = "posted";
const ITALIC_WORD = "itself";

interface GhostCardProps {
  x: number;
  y: number;
  rotation: number;
  delay: number;
  width: number;
  height: number;
}
const GhostCard: React.FC<GhostCardProps> = ({
  x,
  y,
  rotation,
  delay,
  width,
  height,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const reveal = springTo(frame, delay, fps, { damping: 18, stiffness: 110 });
  const drift = clamped(frame, [0, 119], [0, -6]);
  const slowRotate = clamped(frame, [0, 119], [0, rotation * 0.4]);

  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y + drift,
        width,
        height,
        background: "rgba(244,244,245,0.05)",
        border: "1px solid rgba(244,244,245,0.08)",
        borderRadius: 14,
        opacity: reveal * 0.5,
        transform: `rotate(${rotation + slowRotate}deg)`,
        filter: "blur(8px)",
        // Inner ghost block to suggest content
        padding: 20,
      }}
    >
      <div
        style={{
          width: "60%",
          height: 10,
          background: "rgba(244,244,245,0.15)",
          borderRadius: 4,
          marginBottom: 12,
        }}
      />
      <div
        style={{
          width: "40%",
          height: 8,
          background: "rgba(244,244,245,0.10)",
          borderRadius: 4,
        }}
      />
    </div>
  );
};

interface WordRevealProps {
  text: string;
  startFrame: number;
  size: number;
  weight?: number;
  color?: string;
  italic?: boolean;
}
const WordReveal: React.FC<WordRevealProps> = ({
  text,
  startFrame,
  size,
  weight = 800,
  color = colors.darkForeground,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const progress = springTo(frame, startFrame, fps, { damping: 14, stiffness: 180 });
  const y = interpolate(progress, [0, 1], [60, 0]);
  const blur = interpolate(progress, [0, 1], [12, 0]);
  return (
    <span
      style={{
        display: "inline-block",
        fontFamily: fontFamilies.sans,
        fontSize: size,
        fontWeight: weight,
        letterSpacing: "-0.02em",
        color,
        transform: `translateY(${y}px)`,
        opacity: progress,
        filter: `blur(${blur}px)`,
        marginRight: 18,
        lineHeight: 1,
      }}
    >
      {text}
    </span>
  );
};

export const Shot1ColdOpen: React.FC = () => {
  const frame = useCurrentFrame();

  // RGB-split glitch on the ? at frames 84-87
  const glitchActive = frame >= 84 && frame <= 87;
  const glitchOffset = glitchActive ? 4 : 0;
  const glitchColor = glitchActive ? colors.primary : "rgba(244,244,245,0.4)";

  return (
    <AbsoluteFill style={{ background: colors.darkBackground }}>
      <BackgroundGrid dark opacity={0.6} drift={0.04} />

      {/* MID layer — ghost UI cards */}
      <GhostCard x={140} y={680} rotation={-3} delay={28} width={360} height={220} />
      <GhostCard x={1400} y={140} rotation={4} delay={36} width={380} height={240} />
      <GhostCard x={1500} y={760} rotation={-2} delay={44} width={320} height={200} />

      {/* Top-left eyebrow + creator label */}
      <div
        style={{
          position: "absolute",
          top: 64,
          left: 96,
          fontFamily: fontFamilies.sans,
          color: "rgba(244,244,245,0.6)",
          fontSize: 11,
          fontWeight: 500,
          letterSpacing: "0.14em",
          lineHeight: 1.6,
        }}
      >
        <div>{typewriter(RIPPLE_LABEL, frame, 6)}</div>
        <div
          style={{
            marginTop: 6,
            color: colors.darkTextMuted,
            fontSize: 11,
            opacity: clamped(frame, [18, 36], [0, 1]),
          }}
        >
          {typewriter(KIRA_LABEL, frame, 18, 0.7)}
        </div>
      </div>

      {/* Headline anchor */}
      <div
        style={{
          position: "absolute",
          left: 96,
          top: 400,
          color: colors.darkForeground,
          lineHeight: 1.05,
        }}
      >
        {/* Line 1: "What if your UGC" */}
        <div style={{ display: "flex", flexWrap: "wrap" }}>
          <WordReveal text="What" startFrame={12} size={140} />
          <WordReveal text="if" startFrame={18} size={140} />
          <WordReveal text="your" startFrame={24} size={140} />
          <WordReveal text="UGC" startFrame={30} size={140} />
        </div>
        {/* Line 2: "posted" */}
        <div style={{ marginTop: 12 }}>
          <WordReveal text={LINE2} startFrame={54} size={140} />
        </div>
        {/* Line 3: "itself?" — italic shimmer + glitchy ? */}
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            marginTop: 12,
            position: "relative",
          }}
        >
          <span
            style={{
              opacity: clamped(frame, [72, 88], [0, 1]),
              transform: `translateY(${clamped(frame, [72, 88], [60, 0])}px)`,
              fontSize: 160,
              display: "inline-block",
              marginRight: 12,
            }}
          >
            <Italicize word={ITALIC_WORD} size={160} />
          </span>
          {/* The question mark with optional RGB glitch */}
          <span
            style={{
              position: "relative",
              fontFamily: fontFamilies.sans,
              fontWeight: 800,
              fontSize: 144,
              color: glitchColor,
              opacity: clamped(frame, [82, 90], [0, 1]),
              display: "inline-block",
            }}
          >
            ?
            {glitchActive && (
              <>
                <span
                  style={{
                    position: "absolute",
                    left: glitchOffset,
                    top: 0,
                    color: colors.primaryLight,
                    mixBlendMode: "screen",
                    opacity: 0.7,
                  }}
                >
                  ?
                </span>
                <span
                  style={{
                    position: "absolute",
                    left: -glitchOffset,
                    top: 0,
                    color: colors.danger,
                    mixBlendMode: "screen",
                    opacity: 0.5,
                  }}
                >
                  ?
                </span>
              </>
            )}
          </span>
        </div>
      </div>

      {/* "→ now it can." typewriter sub-line */}
      <div
        style={{
          position: "absolute",
          left: 96,
          top: 940,
          fontFamily: fontFamilies.sans,
          fontWeight: 500,
          fontSize: 26,
          color: "rgba(244,244,245,0.55)",
          opacity: clamped(frame, [90, 100], [0, 1]),
        }}
      >
        {typewriter("→ now it can.", frame, 90, 0.5)}
      </div>
    </AbsoluteFill>
  );
};
