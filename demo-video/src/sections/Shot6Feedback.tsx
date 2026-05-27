import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate } from "remotion";
import { colors, springs } from "../theme";
import { fontFamilies } from "../fonts";
import { Italicize } from "../components/Italicize";
import { BackgroundGrid } from "../components/BackgroundGrid";
import { SectionEyebrow } from "../components/SectionEyebrow";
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
  const embedX = interpolate(embedT, [0, 1], [-60, 0]);
  const embedOpacity = clamped(frame, [embedStart, embedStart + 14], [0, 1]);

  // ── 6C — Portfolio reveal (codex v2 fix #3: paint-in fires at
  // portfolioStart + 10 instead of +130 so the right pane doesn't sit
  // empty for 40 frames) ───────────────────────────────────────────
  const portfolioStart = SHOT_START + 90;
  const portfolioOpacity = clamped(frame, [portfolioStart, portfolioStart + 14], [0, 1]);
  const portfolioT = springTo(frame, portfolioStart, fps, springs.overshoot);
  const portfolioX = interpolate(portfolioT, [0, 1], [60, 0]);

  // ── LiveLogStream flash (relative to portfolio appearance) ───────
  const logStart = SHOT_START + 105;
  const logVisible = frame >= logStart && frame <= logStart + 18;
  const logOpacity = logVisible ? clamped(frame, [logStart, logStart + 4], [0, 1]) : 0;

  // ── Portfolio paint-in (pulled from +130 to portfolioStart + 10 so
  // content begins appearing almost immediately after the pane lands) ─
  const paintStart = portfolioStart + 10; // = SHOT_START + 100

  // ── Approval (later in shot) ──────────────────────────────────────
  const approveStart = SHOT_START + 320;

  // URL chip glow for shot-7 handoff (last 30 frames)
  const handoffStart = SHOT_START + 360;
  const handoffPulse = clamped(frame, [handoffStart, SHOT_START + 380], [0, 1]);

  // Layout: section header at top, then 50/50 split
  // Canvas: 1920 wide. Use 80px gutters. Each pane = (1920 - 80 - 80 - 40) / 2 = 860 wide.
  const PANE_TOP = 280;
  const PANE_HEIGHT = 740;
  const LEFT_PANE_X = 80;
  const RIGHT_PANE_X = 80 + 860 + 40; // = 980

  return (
    <AbsoluteFill style={{ background: colors.background }}>
      <BackgroundGrid opacity={0.4} drift={0.06} />

      {/* Section header — slim, sits at top so both panes are 50/50 */}
      <div style={{ position: "absolute", top: 80, left: 96, right: 96 }}>
        <SectionEyebrow text="FEEDBACK · PORTFOLIO" accent={colors.primary} />
        <div
          style={{
            marginTop: 12,
            fontFamily: fontFamilies.sans,
            fontWeight: 800,
            fontSize: 64,
            color: colors.glassText,
            letterSpacing: "-0.025em",
            lineHeight: 1,
            opacity: clamped(frame, [SHOT_START + 6, SHOT_START + 30], [0, 1]),
          }}
        >
          Feedback <Italicize word="finds you" size={72} />. Portfolio{" "}
          <Italicize word="ships itself" size={72} />.
        </div>
      </div>

      {/* LEFT column — Discord (cropped to ~60%) + Thread Reply preview
          (~40%). Codex v2 fix #3: the discord pane no longer leaves 60%
          dead empty space; the bottom is filled with a second product-causal
          motion panel (reaction summary + timestamp). */}
      <div
        style={{
          position: "absolute",
          top: PANE_TOP,
          left: LEFT_PANE_X,
          width: 860,
          height: PANE_HEIGHT,
          opacity: embedOpacity,
          transform: `translateX(${embedX}px)`,
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        {/* Discord pane — cropped to ~60% (440px) so it fits header,
            3 messages, and the compose bar with no dead space. */}
        <div
          style={{
            position: "relative",
            width: "100%",
            height: 440,
            background: colors.discordBg,
            borderRadius: 14,
            boxShadow: "0 20px 50px rgba(0,0,0,0.22)",
            overflow: "hidden",
            border: "1px solid rgba(255,255,255,0.08)",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* Discord chrome with BRAND-BLUE accent (replaced #5865F2 purple
              for the hash badge per critique). */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "14px 22px",
              background: "rgba(0,0,0,0.18)",
              borderBottom: "1px solid rgba(255,255,255,0.06)",
              color: colors.darkForeground,
              fontFamily: fontFamilies.sans,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                width: 26,
                height: 26,
                borderRadius: 6,
                background: colors.primary,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: 700,
                fontSize: 13,
                color: "#fff",
              }}
            >
              #
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>ripple-reviews</div>
              <div style={{ fontSize: 11, color: colors.darkTextDim }}>
                8 online · ✓ verified brand channel
              </div>
            </div>
            <div
              style={{
                fontSize: 10,
                fontFamily: fontFamilies.mono,
                color: colors.darkTextDim,
                letterSpacing: "0.04em",
              }}
            >
              10:31 AM
            </div>
          </div>

          {/* Conversation — flex 1 so it fills the space between header
              and compose bar with no empty bottom area */}
          <div
            style={{
              padding: "18px 22px 8px",
              flex: 1,
              overflow: "hidden",
              position: "relative",
            }}
          >
            <Message
              startFrame={SHOT_START + 20}
              avatar="J"
              avatarColor={colors.primary}
              handle="@brand_jess"
              text="Love this drop, Kira. Got more in this format?"
            />
            <Message
              startFrame={SHOT_START + 50}
              avatar="K"
              avatarColor={colors.primaryLight}
              handle="kira.studio"
              caslon
              text="Yep — here's everything else ↓"
            />
            <Message
              startFrame={SHOT_START + 80}
              avatar="K"
              avatarColor={colors.primaryLight}
              handle="kira.studio"
              caslon
              text={
                <span>
                  fresh portfolio live now →{" "}
                  <span
                    style={{
                      color: colors.primaryPale,
                      borderBottom: `1px solid ${colors.primaryPale}66`,
                      paddingBottom: 1,
                    }}
                  >
                    kira.ripplesite.app
                  </span>
                </span>
              }
            />

            {/* LiveLogStream flash overlay */}
            {logVisible && (
              <div
                style={{
                  position: "absolute",
                  bottom: 12,
                  left: 22,
                  background: "rgba(0,0,0,0.55)",
                  padding: "8px 12px",
                  borderRadius: 8,
                  fontFamily: fontFamilies.mono,
                  fontSize: 11,
                  color: colors.darkTextMuted,
                  opacity: logOpacity,
                  border: `1px solid ${colors.primary}66`,
                }}
              >
                <span style={{ color: colors.primaryPale }}>[14:32:09]</span>{" "}
                generating portfolio... ✓
              </div>
            )}
          </div>

          {/* Compose bar — pinned to the bottom; signals an actively-used
              channel rather than a snapshot. */}
          <div
            style={{
              padding: "12px 22px",
              background: "rgba(0,0,0,0.25)",
              borderTop: "1px solid rgba(255,255,255,0.06)",
              display: "flex",
              alignItems: "center",
              gap: 10,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: "50%",
                background: `${colors.primary}33`,
                color: colors.primaryPale,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 16,
                fontWeight: 700,
                flexShrink: 0,
              }}
            >
              +
            </div>
            <div
              style={{
                flex: 1,
                fontFamily: fontFamilies.sans,
                fontSize: 13,
                color: colors.darkTextDim,
              }}
            >
              Message #ripple-reviews
            </div>
            <div style={{ display: "flex", gap: 10, color: colors.darkTextDim }}>
              <span style={{ fontSize: 14 }}>GIF</span>
              <span style={{ fontSize: 14 }}>😊</span>
              <span style={{ fontSize: 14 }}>↵</span>
            </div>
          </div>
        </div>

        {/* Thread reply preview — fills bottom 40% with a product-causal
            "your reply was sent" panel + reaction summary so the left half
            isn't dead space. */}
        <div
          style={{
            position: "relative",
            width: "100%",
            flex: 1,
            background: colors.surface,
            borderRadius: 14,
            boxShadow: "0 12px 32px rgba(0,0,0,0.10)",
            border: `1px solid ${colors.glassBorder}`,
            padding: "16px 22px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          {/* Header row */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontFamily: fontFamilies.sans,
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: "0.14em",
              textTransform: "uppercase",
              color: colors.glassTextMuted,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: colors.primary,
              }}
            />
            Thread reply · auto-sent
          </div>

          {/* Body — reply + reaction summary + timestamp */}
          {frame >= approveStart ? (
            <div
              style={{
                opacity: clamped(frame, [approveStart, approveStart + 14], [0, 1]),
                transform: `translateY(${clamped(
                  frame,
                  [approveStart, approveStart + 14],
                  [10, 0],
                )}px)`,
              }}
            >
              <Message
                startFrame={approveStart}
                avatar="J"
                avatarColor={colors.primary}
                handle="@brand_jess"
                text={
                  <span>
                    Booked. Sending brief{" "}
                    <span
                      style={{
                        marginLeft: 6,
                        padding: "2px 8px",
                        background: `${colors.primary}30`,
                        color: colors.primary,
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
              {/* Reaction summary row */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  marginTop: 4,
                  paddingLeft: 52,
                }}
              >
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "3px 9px",
                    borderRadius: 999,
                    background: `${colors.primary}14`,
                    border: `1px solid ${colors.primary}40`,
                    fontFamily: fontFamilies.sans,
                    fontSize: 12,
                    fontWeight: 600,
                    color: colors.primary,
                  }}
                >
                  <span style={{ fontSize: 13 }}>👍</span>3
                </div>
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    padding: "3px 9px",
                    borderRadius: 999,
                    background: `${colors.primary}14`,
                    border: `1px solid ${colors.primary}40`,
                    fontFamily: fontFamilies.sans,
                    fontSize: 12,
                    fontWeight: 600,
                    color: colors.primary,
                  }}
                >
                  <span style={{ fontSize: 13 }}>✨</span>1
                </div>
                <div
                  style={{
                    marginLeft: "auto",
                    fontFamily: fontFamilies.mono,
                    fontSize: 12,
                    fontWeight: 600,
                    color: colors.glassTextMuted,
                  }}
                >
                  your reply sent · 10:32 AM
                </div>
              </div>
            </div>
          ) : (
            <div
              style={{
                fontFamily: fontFamilies.sans,
                fontSize: 14,
                color: colors.foreground,
                fontStyle: "italic",
                opacity: 0.7,
              }}
            >
              listening for reactions…
            </div>
          )}
        </div>
      </div>

      {/* RIGHT pane — Portfolio (full Kira Studio site, brand-blue palette) */}
      {frame >= portfolioStart && (
        <div
          style={{
            position: "absolute",
            top: PANE_TOP,
            left: RIGHT_PANE_X,
            width: 860,
            height: PANE_HEIGHT,
            opacity: portfolioOpacity,
            transform: `translateX(${portfolioX}px)`,
          }}
        >
          <div
            style={{
              position: "relative",
              width: "100%",
              height: "100%",
              background: colors.surface,
              borderRadius: 14,
              boxShadow: "0 20px 50px rgba(0,0,0,0.10)",
              overflow: "hidden",
              border: `1px solid ${colors.glassBorder}`,
            }}
          >
            {/* Browser chrome */}
            <div
              style={{
                background: colors.surfaceSecondary,
                padding: "12px 16px",
                display: "flex",
                alignItems: "center",
                gap: 10,
                borderBottom: `1px solid ${colors.glassBorder}`,
              }}
            >
              <div style={{ display: "flex", gap: 6 }}>
                <div style={{ width: 10, height: 10, borderRadius: 999, background: "#ff5f56" }} />
                <div style={{ width: 10, height: 10, borderRadius: 999, background: "#ffbd2e" }} />
                <div style={{ width: 10, height: 10, borderRadius: 999, background: "#27c93f" }} />
              </div>
              <div
                style={{
                  marginLeft: 8,
                  background: colors.surface,
                  border: `1px solid ${colors.glassBorder}`,
                  borderRadius: 8,
                  padding: "5px 12px",
                  fontFamily: fontFamilies.mono,
                  fontSize: 11,
                  color: colors.glassTextMuted,
                  flex: 1,
                  maxWidth: 320,
                }}
              >
                kira.ripplesite.app
              </div>
            </div>

            {/* Portfolio content paint-in */}
            <div style={{ padding: "40px 48px 32px" }}>
              {/* Hero */}
              <div
                style={{
                  opacity: clamped(frame, [paintStart, paintStart + 14], [0, 1]),
                  transform: `translateY(${clamped(frame, [paintStart, paintStart + 14], [12, 0])}px)`,
                  textAlign: "center",
                }}
              >
                <div
                  style={{
                    fontFamily: fontFamilies.display,
                    fontStyle: "italic",
                    fontSize: 56,
                    color: colors.glassText,
                    marginBottom: 10,
                    letterSpacing: "-0.01em",
                  }}
                >
                  Kira Studio
                </div>
                <div
                  style={{
                    fontFamily: fontFamilies.sans,
                    fontSize: 15,
                    color: colors.glassTextMuted,
                    letterSpacing: "0.01em",
                  }}
                >
                  Beauty content for digital-first brands.
                </div>
              </div>

              {/* Hero image — codex v3 polish #1: layered "case-study video
                *  preview" feel. Brand-blue gradient backdrop + dotted texture +
                *  play triangle + duration pill + caption strip so it reads as a
                *  real portfolio hero rather than a flat gradient swatch. */}
              <div
                style={{
                  marginTop: 24,
                  height: 200,
                  borderRadius: 12,
                  background: `linear-gradient(135deg, ${colors.primary}, ${colors.primaryPale})`,
                  opacity: clamped(frame, [paintStart + 10, paintStart + 26], [0, 1]),
                  transform: `translateY(${clamped(frame, [paintStart + 10, paintStart + 26], [16, 0])}px)`,
                  boxShadow: "0 8px 24px rgba(37,99,235,0.22)",
                  position: "relative",
                  overflow: "hidden",
                }}
              >
                {/* Dotted texture overlay — thumbnail "feel" */}
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    backgroundImage:
                      "radial-gradient(rgba(255,255,255,0.18) 1px, transparent 1px)",
                    backgroundSize: "14px 14px",
                    opacity: 0.55,
                  }}
                />
                {/* Center play triangle */}
                <div
                  style={{
                    position: "absolute",
                    top: "50%",
                    left: "50%",
                    transform: "translate(-50%, -50%)",
                    width: 64,
                    height: 64,
                    borderRadius: "50%",
                    background: "rgba(255,255,255,0.94)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
                  }}
                >
                  <div
                    style={{
                      width: 0,
                      height: 0,
                      borderTop: "12px solid transparent",
                      borderBottom: "12px solid transparent",
                      borderLeft: `18px solid ${colors.primary}`,
                      marginLeft: 4,
                    }}
                  />
                </div>
                {/* Duration pill — top-right */}
                <div
                  style={{
                    position: "absolute",
                    top: 12,
                    right: 12,
                    padding: "4px 8px",
                    borderRadius: 6,
                    background: "rgba(0,0,0,0.55)",
                    color: "#fff",
                    fontFamily: fontFamilies.sans,
                    fontSize: 10,
                    fontWeight: 600,
                    letterSpacing: "0.02em",
                  }}
                >
                  0:42 · CASE STUDY
                </div>
                {/* Caption strip — bottom */}
                <div
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: 0,
                    padding: "10px 14px",
                    background: "linear-gradient(180deg, transparent, rgba(0,0,0,0.35))",
                    color: "#fff",
                    fontFamily: fontFamilies.sans,
                    fontSize: 12,
                    fontWeight: 500,
                    letterSpacing: "0.01em",
                  }}
                >
                  Featured · 24 brand collaborations · 6.4M reach
                </div>
              </div>

              {/* Mini work-grid — codex v2 fix #2: real case-study tiles
                  with logo placeholder + brand label + niche + reach so
                  they read as a portfolio, not flat gradient swatches. */}
              <div
                style={{
                  marginTop: 16,
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr 1fr",
                  gap: 10,
                }}
              >
                {[
                  { name: "BRAND ONE", niche: "Cosmetics", reach: "1.2M reach", initials: "B1" },
                  { name: "BRAND TWO", niche: "Skincare", reach: "840k reach", initials: "B2" },
                  { name: "BRAND THREE", niche: "Wellness", reach: "2.1M reach", initials: "B3" },
                ].map((tile, i) => {
                  const start = paintStart + 20 + i * 5;
                  const opacity = clamped(frame, [start, start + 12], [0, 1]);
                  const ty = clamped(frame, [start, start + 12], [10, 0]);
                  return (
                    <div
                      key={tile.name}
                      style={{
                        height: 108,
                        borderRadius: 10,
                        background: `linear-gradient(135deg, ${colors.primaryLight}, ${colors.primaryPale})`,
                        opacity,
                        transform: `translateY(${ty}px)`,
                        border: `1px solid ${colors.glassBorder}`,
                        position: "relative",
                        overflow: "hidden",
                        padding: 10,
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "space-between",
                      }}
                    >
                      {/* Dotted texture for "thumbnail" feel */}
                      <div
                        style={{
                          position: "absolute",
                          inset: 0,
                          backgroundImage:
                            "radial-gradient(rgba(255,255,255,0.20) 1px, transparent 1px)",
                          backgroundSize: "10px 10px",
                          opacity: 0.5,
                        }}
                      />
                      {/* Logo placeholder square */}
                      <div
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: 6,
                          background: "rgba(255,255,255,0.92)",
                          color: colors.primary,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontFamily: fontFamilies.sans,
                          fontSize: 11,
                          fontWeight: 800,
                          letterSpacing: "0.02em",
                          boxShadow: "0 2px 6px rgba(0,0,0,0.10)",
                          position: "relative",
                          zIndex: 1,
                        }}
                      >
                        {tile.initials}
                      </div>
                      {/* Label rows */}
                      <div style={{ position: "relative", zIndex: 1, color: "#ffffff" }}>
                        <div
                          style={{
                            fontFamily: fontFamilies.sans,
                            fontSize: 10,
                            fontWeight: 800,
                            letterSpacing: "0.12em",
                            textShadow: "0 1px 4px rgba(0,0,0,0.30)",
                          }}
                        >
                          {tile.name}
                        </div>
                        <div
                          style={{
                            fontFamily: fontFamilies.sans,
                            fontSize: 9.5,
                            fontWeight: 500,
                            marginTop: 1,
                            opacity: 0.92,
                            textShadow: "0 1px 3px rgba(0,0,0,0.30)",
                          }}
                        >
                          {tile.niche} · {tile.reach}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Brands row */}
              <div
                style={{
                  marginTop: 20,
                  display: "flex",
                  gap: 16,
                  justifyContent: "center",
                }}
              >
                {["BRAND ONE", "BRAND TWO", "BRAND THREE", "BRAND FOUR", "BRAND FIVE"].map(
                  (b, i) => {
                    const start = paintStart + 40 + i * 3;
                    return (
                      <div
                        key={b}
                        style={{
                          fontFamily: fontFamilies.sans,
                          fontSize: 11,
                          fontWeight: 600,
                          letterSpacing: "0.12em",
                          color: colors.glassTextDim,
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
                  marginTop: 28,
                  display: "flex",
                  justifyContent: "center",
                  opacity: clamped(frame, [paintStart + 60, paintStart + 80], [0, 1]),
                }}
              >
                <div
                  style={{
                    background: colors.primary,
                    color: "#fff",
                    padding: "12px 24px",
                    borderRadius: 999,
                    fontFamily: fontFamilies.sans,
                    fontSize: 14,
                    fontWeight: 600,
                    boxShadow: `0 8px 24px ${colors.primary}66`,
                    transform: `translateY(${
                      frame >= paintStart + 80 && Math.floor(frame / 8) % 2 === 0 ? -2 : 0
                    }px)`,
                    transition: "transform 0.2s",
                  }}
                >
                  Get in touch →
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* URL chip pulse glow at the end (for shot-7 handoff) */}
      {frame >= handoffStart && (
        <div
          style={{
            position: "absolute",
            bottom: 60,
            left: "50%",
            transform: "translateX(-50%)",
            fontFamily: fontFamilies.mono,
            fontSize: 18,
            color: colors.primary,
            padding: "10px 18px",
            background: colors.surface,
            border: `1px solid ${colors.primary}`,
            borderRadius: 999,
            boxShadow: `0 0 ${24 + handoffPulse * 24}px ${colors.primary}66`,
            opacity: handoffPulse,
            fontWeight: 600,
          }}
        >
          kira.ripplesite.app
        </div>
      )}
    </AbsoluteFill>
  );
};
