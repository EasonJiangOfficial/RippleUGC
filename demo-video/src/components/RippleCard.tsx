import React from "react";
import { colors, radii, shadows } from "../theme";

interface RippleCardProps {
  children: React.ReactNode;
  variant?: "surface" | "glass" | "dark";
  style?: React.CSSProperties;
  padding?: number;
  /** Show a conic-gradient hover ring (premium feel). */
  conicRing?: boolean;
  conicAngle?: number;
}

/**
 * Mirrors GlassCard from the app (surface variant by default).
 * NB: avoids backdrop-filter for now (Remotion's chromium honors it but it's
 * expensive); the glass variant uses an opaque tint that reads correctly.
 */
export const RippleCard: React.FC<RippleCardProps> = ({
  children,
  variant = "surface",
  style,
  padding = 24,
  conicRing = false,
  conicAngle = 0,
}) => {
  const baseStyle: React.CSSProperties = {
    position: "relative",
    padding,
    borderRadius: radii.card,
    boxShadow: shadows.card,
  };

  if (variant === "surface") {
    Object.assign(baseStyle, {
      background: colors.surface,
      border: `1px solid ${colors.glassBorder}`,
    });
  } else if (variant === "glass") {
    Object.assign(baseStyle, {
      background: "rgba(255, 255, 255, 0.75)",
      border: `1px solid ${colors.glassBorder}`,
      backdropFilter: "blur(24px)",
      WebkitBackdropFilter: "blur(24px)",
      borderRadius: radii.glass,
    });
  } else if (variant === "dark") {
    Object.assign(baseStyle, {
      background: "rgba(255, 255, 255, 0.06)",
      border: "1px solid rgba(255, 255, 255, 0.08)",
      color: colors.darkForeground,
    });
  }

  if (conicRing) {
    // Approximate a conic-gradient border by overlaying a 2px ring
    return (
      <div style={{ ...baseStyle, ...style }}>
        <div
          aria-hidden
          style={{
            position: "absolute",
            inset: -2,
            borderRadius: (baseStyle.borderRadius as number) + 2,
            padding: 2,
            background: `conic-gradient(from ${conicAngle}deg, ${colors.primaryPale}, ${colors.primaryLight}, ${colors.primaryHover}, ${colors.tiktokAccent}, ${colors.primaryLight}, ${colors.primaryPale})`,
            WebkitMask:
              "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
            mask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
            WebkitMaskComposite: "xor",
            maskComposite: "exclude",
            pointerEvents: "none",
          }}
        />
        {children}
      </div>
    );
  }

  return <div style={{ ...baseStyle, ...style }}>{children}</div>;
};
