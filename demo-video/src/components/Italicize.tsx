import React from "react";
import { fontFamilies } from "../fonts";
import { colors } from "../theme";

interface ItalicizeProps {
  word: string;
  shimmer?: boolean;
  size?: number;
  /** When true, render in white for dark canvases. */
  light?: boolean;
}

/**
 * The Caslon italic emphasis word — the brand's signature.
 * Mirrors `.font-display italic text-shimmer text-[1.12em]` from the app.
 */
export const Italicize: React.FC<ItalicizeProps> = ({
  word,
  shimmer = true,
  size,
  light = false,
}) => {
  const baseStyle: React.CSSProperties = {
    fontFamily: fontFamilies.display,
    fontStyle: "italic",
    fontWeight: 400,
    fontSize: size ? size * 1.08 : "1.08em",
    lineHeight: 1,
    display: "inline-block",
  };

  if (shimmer) {
    // 5-stop blue gradient matching .text-shimmer (globals.css)
    return (
      <span
        style={{
          ...baseStyle,
          background: `linear-gradient(90deg, ${colors.primary} 0%, ${colors.primaryLight} 25%, ${colors.primaryPale} 50%, ${colors.primaryLight} 75%, ${colors.primary} 100%)`,
          backgroundSize: "200% auto",
          WebkitBackgroundClip: "text",
          backgroundClip: "text",
          WebkitTextFillColor: "transparent",
          padding: "0.05em 0.15em",
          margin: "-0.05em -0.15em",
        }}
      >
        {word}
      </span>
    );
  }

  return (
    <span
      style={{
        ...baseStyle,
        color: light ? colors.primaryLight : colors.primary,
      }}
    >
      {word}
    </span>
  );
};
