import React from "react";

interface CursorProps {
  x: number;
  y: number;
  /** Pressed scale (1 = idle, 0.86 = click). */
  pressed?: boolean;
}

/**
 * macOS-style pointer cursor — used as a character driving interactions.
 */
export const Cursor: React.FC<CursorProps> = ({ x, y, pressed = false }) => {
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        transform: `translate(-2px, -2px) scale(${pressed ? 0.86 : 1})`,
        transformOrigin: "0 0",
        pointerEvents: "none",
        filter: "drop-shadow(0 2px 8px rgba(0,0,0,0.25))",
        zIndex: 1000,
      }}
    >
      <svg width="28" height="32" viewBox="0 0 28 32" fill="none">
        <path
          d="M6 4 L6 26 L11 21 L13.5 27 L17 25 L14 19 L20 19 Z"
          fill="#111111"
          stroke="#ffffff"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
};
