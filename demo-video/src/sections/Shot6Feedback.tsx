import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate } from "remotion";
import { colors, springs } from "../theme";
import { fontFamilies } from "../fonts";
import { Italicize } from "../components/Italicize";
import { BackgroundGrid } from "../components/BackgroundGrid";
import { SectionEyebrow } from "../components/SectionEyebrow";
import { RippleCard } from "../components/RippleCard";
import { springTo, clamped } from "../utils";

const SHOT_START = 1200;

interface MessageProps {
  startFrame: number;
  avatar: string;
  avatarColor: string;
  handle: string;
  text: React.ReactNode;
  caslon?: boolean;
}
const Message: React.FC<MessageProps> = ({
  startFrame,
  avatar,
  avatarColor,
  handle,
  text,
  caslon,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = springTo(frame, startFrame, fps, springs.snap);
  const opacity = clamped(frame, [startFrame, startFrame + 14], [0, 1]);
  const x = interpolate(t, [0, 1], [40, 0]);

  return (
    <div
      style={{
        display: "flex",
        gap: 12,
        marginBottom: 16,
        opacity,
        transform: `translateX(${x}px)`,
      }}
    >
      <div
        style={{
          width: 40,
          height: 40,
          borderRadius: "50%",
          background: avatarColor,
          color: "#fff",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: fontFamilies.sans,
          fontSize: 16,
          fontWeight: 700,
          flexShrink: 0,
        }}
      >
        {avatar}
      </div>
      <div>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 4 }}>
          <span
            style={{
              fontFamily: caslon ? fontFamilies.display : fontFamilies.sans,
              fontStyle: caslon ? "italic" : "normal",
              fontSize: 14,
              fontWeight: caslon ? 400 : 600,
              color: colors.darkForeground,
            }}
          >
            {handle}
          </span>
          <span style={{ fontSize: 10, color: colors.darkTextDim, fontFamily: fontFamilies.sans }}>
            today
          </span>
        </div>
        <div
          style={{
            fontFamily: fontFamilies.sans,
            fontSize: 14,
            color: colors.darkForeground,
            lineHeight: 1.5,
          }}
        >
          {text}
        </div>
      </div>
    </div>
  );
};

export const Shot6Feedback: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // ── 6A — Discord embed appears (1200–1259) ────────────────────────
  const embedStart = SHOT_START - 5;
  const embedT = springTo(frame, embedStart, fps, springs.snap);
  const embedX = interpolate(embedT, [0, 1], [60, 0]);
  const embedOpacity = clamped(frame, [embedStart, embedStart + 14], [0, 1]);

  // ── 6C — Portfolio link materializes (1380–1469) ──────────────────
  const portfolioStart = SHOT_START + 180;
  const portfolioOpacity = clamped(frame, [portfolioStart, portfolioStart + 14], [0, 1]);
  const portfolioScale = springTo(frame, portfolioStart, fps, springs.overshoot);

  // ── LiveLogStream flash (1395 = SHOT_START + 195) ────────────────
  const logStart = SHOT_START + 195;
  const logVisible = frame >= logStart && frame <= logStart + 18;
  const logOpacity = logVisible ? clamped(frame, [logStart, logStart + 4], [0, 1]) : 0;

  // ── Portfolio paint-in (1470–1559) ────────────────────────────────
  const paintStart = SHOT_START + 270;

  // ── Approval (1560–1589) ──────────────────────────────────────────
  const approveStart = SHOT_START + 360;

  // URL chip glow for shot-7 handoff (last 30 frames)
  const handoffStart = SHOT_START + 380;
  const handoffPulse = clamped(frame, [handoffStart, SHOT_START + 390], [0, 1]);

  return (
    <AbsoluteFill style={{ background: colors.background }}>
      <BackgroundGrid opacity={0.4} drift={0.06} />

      {/* LEFT 40% — headline */}
      <div style={{ position: "absolute", top: 96, left: 96, width: 700 }}>
        <SectionEyebrow text="FEEDBACK" accent={colors.discord} />
        <div
          style={{
            marginTop: 16,
            fontFamily: fontFamilies.sans,
            fontWeight: 800,
            fontSize: 80,
            color: colors.glassText,
            letterSpacing: "-0.025em",
            lineHeight: 1.02,
            opacity: clamped(frame, [SHOT_START + 6, SHOT_START + 36], [0, 1]),
          }}
        >
          Feedback that <Italicize word="finds you" size={88} />.
        </div>
        <div
          style={{
            marginTop: 18,
            fontFamily: fontFamilies.sans,
            fontSize: 18,
            color: colors.glassTextMuted,
            maxWidth: 480,
            opacity: clamped(frame, [SHOT_START + 18, SHOT_START + 50], [0, 1]),
          }}
        >
          Brands review and approve in the channels you already live in.
        </div>
      </div>

      {/* RIGHT 60% — Discord embed window */}
      <div
        style={{
          position: "absolute",
          top: 80,
          right: 60,
          width: 1040,
          height: 920,
          opacity: embedOpacity,
          transform: `translateX(${embedX}px)`,
        }}
      >
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            background: colors.discordBg,
            borderRadius: 14,
            boxShadow: "0 24px 60px rgba(0,0,0,0.25)",
            overflow: "hidden",
            border: "1px solid rgba(255,255,255,0.06)",
          }}
        >
          {/* Discord chrome */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "16px 24px",
              background: "rgba(0,0,0,0.18)",
              borderBottom: "1px solid rgba(255,255,255,0.06)",
              color: colors.darkForeground,
              fontFamily: fontFamilies.sans,
            }}
          >
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: 6,
                background: colors.discord,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: 700,
                fontSize: 14,
                color: "#fff",
              }}
            >
              #
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>ripple-reviews</div>
              <div style={{ fontSize: 11, color: colors.darkTextDim }}>142 members · 8 online</div>
            </div>
          </div>

          {/* Conversation */}
          <div style={{ padding: 28, height: "calc(100% - 70px)", overflow: "hidden" }}>
            <Message
              startFrame={SHOT_START + 30}
              avatar="J"
              avatarColor="#E1306C"
              handle="@brand_jess"
              text="Love this drop, Kira. Got more in this format?"
            />
            <Message
              startFrame={SHOT_START + 80}
              avatar="K"
              avatarColor={colors.primary}
              handle="kira.studio"
              caslon
              text="Yep — here's everything else ↓"
            />
            <Message
              startFrame={SHOT_START + 120}
              avatar="K"
              avatarColor={colors.primary}
              handle="kira.studio"
              caslon
              text={
                <span>
                  fresh portfolio live now →{" "}
                  <span
                    style={{
                      color: colors.primaryLight,
                      borderBottom: `1px solid ${colors.primaryLight}66`,
                      paddingBottom: 1,
                    }}
                  >
                    kira.ripplesite.app
                  </span>
                </span>
              }
            />

            {/* Portfolio preview card (embedded) */}
            {frame >= portfolioStart && (
              <div
                style={{
                  marginTop: 20,
                  marginLeft: 52,
                  opacity: portfolioOpacity,
                  transform: `scale(${interpolate(portfolioScale, [0, 1], [0.96, 1])})`,
                  width: 720,
                  background: "#FAF5EE",
                  borderRadius: 12,
                  border: `1px solid rgba(0,0,0,0.06)`,
                  overflow: "hidden",
                  boxShadow: "0 12px 28px rgba(0,0,0,0.18)",
                }}
              >
                {/* Browser chrome */}
                <div
                  style={{
                    background: "rgba(255,255,255,0.6)",
                    padding: "10px 14px",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    borderBottom: "1px solid rgba(0,0,0,0.05)",
                  }}
                >
                  <div style={{ display: "flex", gap: 6 }}>
                    <div style={{ width: 8, height: 8, borderRadius: 999, background: "#ff5f56" }} />
                    <div style={{ width: 8, height: 8, borderRadius: 999, background: "#ffbd2e" }} />
                    <div style={{ width: 8, height: 8, borderRadius: 999, background: "#27c93f" }} />
                  </div>
                  <div
                    style={{
                      marginLeft: 6,
                      fontFamily: fontFamilies.mono,
                      fontSize: 10,
                      color: "#6b7280",
                    }}
                  >
                    kira.ripplesite.app
                  </div>
                </div>

                {/* Portfolio content paint-in */}
                <div style={{ padding: "28px 32px 24px" }}>
                  {/* Hero */}
                  <div
                    style={{
                      opacity: clamped(frame, [paintStart, paintStart + 14], [0, 1]),
                      transform: `translateY(${clamped(frame, [paintStart, paintStart + 14], [12, 0])}px)`,
                    }}
                  >
                    <div
                      style={{
                        fontFamily: fontFamilies.display,
                        fontStyle: "italic",
                        fontSize: 38,
                        color: "#1f1f1f",
                        textAlign: "center",
                        marginBottom: 8,
                      }}
                    >
                      Kira Studio
                    </div>
                    <div
                      style={{
                        fontFamily: fontFamilies.sans,
                        fontSize: 13,
                        color: "#6b7280",
                        textAlign: "center",
                      }}
                    >
                      Beauty content for digital-first brands.
                    </div>
                  </div>
                  {/* Hero image */}
                  <div
                    style={{
                      marginTop: 14,
                      height: 140,
                      borderRadius: 8,
                      background: "linear-gradient(135deg, #f5d1d8, #e6a1b5)",
                      opacity: clamped(frame, [paintStart + 10, paintStart + 24], [0, 1]),
                      transform: `translateY(${clamped(frame, [paintStart + 10, paintStart + 24], [16, 0])}px)`,
                    }}
                  />
                  {/* Brands row */}
                  <div
                    style={{
                      marginTop: 16,
                      display: "flex",
                      gap: 12,
                      justifyContent: "center",
                    }}
                  >
                    {["BRAND ONE", "BRAND TWO", "BRAND THREE", "BRAND FOUR", "BRAND FIVE"].map(
                      (b, i) => {
                        const start = paintStart + 20 + i * 3;
                        return (
                          <div
                            key={b}
                            style={{
                              fontFamily: fontFamilies.sans,
                              fontSize: 10,
                              fontWeight: 600,
                              letterSpacing: "0.1em",
                              color: "#9ca3af",
                              opacity: clamped(frame, [start, start + 12], [0, 1]),
                            }}
                          >
                            {b}
                          </div>
                        );
                      },
                    )}
                  </div>

                  {/* Get in touch CTA */}
                  <div
                    style={{
                      marginTop: 20,
                      display: "flex",
                      justifyContent: "center",
                      opacity: clamped(frame, [paintStart + 60, paintStart + 80], [0, 1]),
                    }}
                  >
                    <div
                      style={{
                        background: "#1f1f1f",
                        color: "#fff",
                        padding: "8px 18px",
                        borderRadius: 999,
                        fontFamily: fontFamilies.sans,
                        fontSize: 12,
                        fontWeight: 600,
                        transform: `translateY(${frame >= paintStart + 80 && Math.floor(frame / 8) % 2 === 0 ? -2 : 0}px)`,
                        transition: "transform 0.2s",
                      }}
                    >
                      Get in touch →
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* LiveLogStream flash */}
            {logVisible && (
              <div
                style={{
                  position: "absolute",
                  bottom: 240,
                  left: 80,
                  background: "rgba(0,0,0,0.5)",
                  padding: "10px 14px",
                  borderRadius: 8,
                  fontFamily: fontFamilies.mono,
                  fontSize: 11,
                  color: colors.darkTextMuted,
                  opacity: logOpacity,
                  border: `1px solid ${colors.success}66`,
                }}
              >
                <span style={{ color: colors.success }}>[14:32:09]</span> generating portfolio... ✓
              </div>
            )}

            {/* Approval message */}
            {frame >= approveStart && (
              <div
                style={{
                  marginTop: 16,
                  opacity: clamped(frame, [approveStart, approveStart + 14], [0, 1]),
                }}
              >
                <Message
                  startFrame={approveStart}
                  avatar="J"
                  avatarColor="#E1306C"
                  handle="@brand_jess"
                  text={
                    <span>
                      Booked. Sending brief{" "}
                      <span
                        style={{
                          marginLeft: 6,
                          padding: "2px 8px",
                          background: `${colors.success}30`,
                          color: colors.successLight,
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      >
                        +$500 contracted
                      </span>
                    </span>
                  }
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* URL chip pulse glow at the end (for shot-7 handoff) */}
      {frame >= handoffStart && (
        <div
          style={{
            position: "absolute",
            bottom: 60,
            right: 220,
            fontFamily: fontFamilies.mono,
            fontSize: 16,
            color: colors.primary,
            padding: "8px 14px",
            background: colors.surface,
            border: `1px solid ${colors.primary}`,
            borderRadius: 999,
            boxShadow: `0 0 ${24 + handoffPulse * 24}px ${colors.primary}66`,
            opacity: handoffPulse,
          }}
        >
          kira.ripplesite.app
        </div>
      )}
    </AbsoluteFill>
  );
};
