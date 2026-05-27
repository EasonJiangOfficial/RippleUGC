/**
 * RippleUGC brand tokens — mirrored from `app/globals.css`.
 * The video MUST use these tokens. See docs/DEMO_VIDEO/STYLE_INVENTORY.md.
 */

export const colors = {
  // Light mode (the canonical canvas for the body of the video)
  background: "#f7f7f8",
  foreground: "#111111",
  surface: "#ffffff",
  surfaceSecondary: "#f0f0f2",
  surfaceHover: "#eaeaed",
  glassBorder: "rgba(0, 0, 0, 0.07)",
  glassText: "#111111",
  glassTextMuted: "#6b7280",
  glassTextDim: "#9ca3af",

  // Semantic
  primary: "#2563eb",
  primaryHover: "#1d4ed8",
  primaryLight: "#3b82f6",
  primaryPale: "#93c5fd",
  success: "#059669",
  successLight: "#10b981",
  warning: "#d97706",
  warningLight: "#f59e0b",
  danger: "#dc2626",

  // Platform
  instagram: "#E1306C",
  tiktok: "#010101",
  tiktokAccent: "#6366f1",
  youtube: "#FF0000",
  discord: "#5865F2",
  discordBg: "#36393F",

  // Dark mode (cold open + outro)
  darkBackground: "#09090b",
  darkForeground: "#f4f4f5",
  darkTextMuted: "#a1a1aa",
  darkTextDim: "#71717a",
};

export const fonts = {
  // Filled in at runtime by loadFonts()
  sans: "Inter, ui-sans-serif, system-ui, sans-serif",
  display: "'Libre Caslon Display', Georgia, serif",
  mono: "'JetBrains Mono', ui-monospace, monospace",
};

export const radii = {
  card: 14, // surface-card
  glass: 16, // glass-panel
  button: 12,
  nested: 8,
  full: 9999,
};

export const shadows = {
  card: "0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)",
  cardHover: "0 4px 14px rgba(0,0,0,0.08), 0 2px 4px rgba(0,0,0,0.04)",
  modal: "0 20px 50px rgba(0,0,0,0.18)",
  button: "0 1px 3px rgba(0,0,0,0.12), 0 1px 2px rgba(0,0,0,0.08)",
  buttonGlow: "0 8px 32px rgba(37,99,235,0.4)",
};

/**
 * Canonical spring physics — match the live app's Framer Motion configs
 * (see STYLE_INVENTORY.md section 6).
 */
export const springs = {
  // Snappy (toasts, modals, sidebar pill, status pills)
  snappy: { damping: 25, stiffness: 400, mass: 1 },
  // Default UI motion
  default: { damping: 20, stiffness: 150, mass: 0.5 },
  // Gentle counting up
  gentle: { damping: 20, stiffness: 100, mass: 0.5 },
  // Slow parallax
  slow: { damping: 30, stiffness: 50, mass: 1 },
  // Spring overshoot for card landings (Linear-style)
  overshoot: { damping: 12, stiffness: 200, mass: 1 },
  // Magnetic snap (Cron-style)
  snap: { damping: 18, stiffness: 280, mass: 1 },
};

/**
 * Frame ranges per shot (v2 plan).
 */
export const SHOTS = {
  shot1: { start: 0, end: 119, duration: 120 }, // Cold open
  shot2: { start: 120, end: 359, duration: 240 }, // Inspiration
  shot3: { start: 360, end: 599, duration: 240 }, // Schedule + warmup
  shot4: { start: 600, end: 869, duration: 270 }, // Publish
  shot5: { start: 870, end: 1199, duration: 330 }, // Earn
  shot6: { start: 1200, end: 1589, duration: 390 }, // Feedback + portfolio
  shot7: { start: 1590, end: 1739, duration: 150 }, // Outro
} as const;

export const TOTAL_FRAMES = 1740; // 58 s @ 30 fps
export const FPS = 30;
export const VIDEO_WIDTH = 1920;
export const VIDEO_HEIGHT = 1080;
