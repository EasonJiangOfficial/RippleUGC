"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";

interface ConfettiPiece {
  readonly id: number;
  readonly x: number;
  readonly color: string;
  readonly delay: number;
  readonly rotation: number;
  readonly size: number;
}

/* The data-viz ramp, which is the app's only sanctioned set of separable
   decorative hues. These were pre-V2 Tailwind literals (two of them the same
   blue twice), so the celebration burst neither followed the theme nor matched
   anything else on screen. Inline styles, so no Tailwind safelist applies. */
const COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--chart-8)",
];

function generatePieces(count: number): readonly ConfettiPiece[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i,
    x: Math.random() * 100,
    color: COLORS[Math.floor(Math.random() * COLORS.length)],
    delay: Math.random() * 0.3,
    rotation: Math.random() * 360,
    size: 6 + Math.random() * 6,
  }));
}

interface ConfettiProps {
  /** When true, confetti fires and auto-dismisses after ~2s */
  readonly active: boolean;
  /** Number of confetti pieces */
  readonly count?: number;
  /** Called when animation completes */
  readonly onComplete?: () => void;
}

export function Confetti({ active, count = 40, onComplete }: ConfettiProps) {
  const [pieces, setPieces] = useState<readonly ConfettiPiece[]>([]);

  useEffect(() => {
    if (active) {
      setPieces(generatePieces(count));
      const timer = setTimeout(() => {
        setPieces([]);
        onComplete?.();
      }, 2500);
      return () => clearTimeout(timer);
    } else {
      setPieces([]);
    }
  }, [active, count, onComplete]);

  return (
    <AnimatePresence>
      {pieces.length > 0 && (
        <div className="fixed inset-0 pointer-events-none z-[100] overflow-hidden">
          {pieces.map((piece) => (
            <motion.div
              key={piece.id}
              initial={{
                x: `${piece.x}vw`,
                y: -20,
                rotate: 0,
                opacity: 1,
                scale: 1,
              }}
              animate={{
                y: "110vh",
                rotate: piece.rotation + 720,
                opacity: [1, 1, 0.8, 0],
                scale: [1, 1.2, 0.8, 0.5],
              }}
              transition={{
                duration: 2 + Math.random(),
                delay: piece.delay,
                ease: [0.25, 0.46, 0.45, 0.94],
              }}
              style={{
                position: "absolute",
                width: piece.size,
                height: piece.size,
                backgroundColor: piece.color,
                // Confetti particles, not UI chrome: the 50%/2px coin-flip IS the
                // shape variety. Allowlisted in the radius guard.
                borderRadius: Math.random() > 0.5 ? "50%" : "2px",
              }}
            />
          ))}
        </div>
      )}
    </AnimatePresence>
  );
}
