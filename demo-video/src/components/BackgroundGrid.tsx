import React from "react";
import { useCurrentFrame } from "remotion";

interface BackgroundGridProps {
  /** Dark canvases get a lighter dot; light canvases a darker dot. */
  dark?: boolean;
  /** Opacity multiplier on the grid (0..1) */
  opacity?: number;
  /** Parallax drift speed in pixels per frame on Y axis. */
  drift?: number;
}

/**
 * Subtle dot grid background pattern — Linear-style depth layer.
 * 40 px cell. Slowly drifts on Y for the parallax effect.
 */
export const BackgroundGrid: React.FC<BackgroundGridProps> = ({
  dark = false,
  opacity = 1,
  drift = 0.08,
}) => {
  const frame = useCurrentFrame();
  const dotColor = dark ? "rgba(244,244,245,0.18)" : "rgba(17,17,17,0.10)";
  const yOffset = -frame * drift;

  return (
    <div
      style={{
        position: "absolute",
        inset: -80,
        backgroundImage: `radial-gradient(circle, ${dotColor} 1px, transparent 1px)`,
        backgroundSize: "40px 40px",
        backgroundPosition: `0 ${yOffset}px`,
        opacity,
        pointerEvents: "none",
      }}
    />
  );
};
