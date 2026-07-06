import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** Bundled Inter weights used by the digest card SVG renderer (server has no system fonts). */
export const DIGEST_CARD_FONT_FILES = [
  require.resolve("@fontsource/inter/files/inter-latin-400-normal.woff2"),
  require.resolve("@fontsource/inter/files/inter-latin-700-normal.woff2"),
] as const;

export const DIGEST_CARD_FONT_FAMILY = "Inter";
