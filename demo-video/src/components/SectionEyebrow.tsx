import React from "react";
import { fontFamilies } from "../fonts";
import { colors } from "../theme";

interface SectionEyebrowProps {
  text: string;
  /** Accent color for the dot. */
  accent?: string;
  light?: boolean;
}

/**
 * 11 px tracked uppercase label with a 6 px accent dot — matches
 * `components/inspiration/SectionHeader.tsx` eyebrow pattern.
 */
export const SectionEyebrow: React.FC<SectionEyebrowProps> = ({
  text,
  accent = colors.primary,
  light = false,
}) => {
  return (
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        fontFamily: fontFamilies.sans,
        fontSize: 11,
        fontWeight: 600,
        letterSpacing: "0.14em",
        textTransform: "uppercase",
        color: light ? colors.darkTextMuted : colors.glassTextMuted,
      }}
    >
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: "50%",
          background: accent,
          boxShadow: `0 0 12px ${accent}80`,
        }}
      />
      {text}
    </div>
  );
};
