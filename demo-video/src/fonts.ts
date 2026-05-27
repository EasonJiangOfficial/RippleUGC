/**
 * Font loaders. Called once from Root so all fonts are present before render.
 */
import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { loadFont as loadCaslon } from "@remotion/google-fonts/LibreCaslonDisplay";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";

const inter = loadInter("normal", {
  weights: ["400", "500", "600", "700", "800"],
  subsets: ["latin"],
});
// Libre Caslon Display only ships in "normal" style — we apply italic via CSS
const caslon = loadCaslon("normal", {
  weights: ["400"],
  subsets: ["latin"],
});
const mono = loadMono("normal", {
  weights: ["400", "500", "600"],
  subsets: ["latin"],
});

export const fontFamilies = {
  sans: inter.fontFamily,
  display: caslon.fontFamily,
  mono: mono.fontFamily,
};

export async function ensureFontsLoaded(): Promise<void> {
  await Promise.all([
    inter.waitUntilDone(),
    caslon.waitUntilDone(),
    mono.waitUntilDone(),
  ]);
}
