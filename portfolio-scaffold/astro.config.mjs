// @ts-check
import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import tailwind from "@astrojs/tailwind";

/**
 * Static-site config for a generated UGC creator portfolio.
 *
 * - `output: "static"` — every page is pre-rendered to plain HTML in `dist/`.
 *   The portfolio worker uploads that `dist/` directory to Vercel as a static
 *   deployment, so there is NO server runtime.
 * - React is wired up only for the few interactive islands (animated counters,
 *   the trial-countdown banner). Everything else is zero-JS Astro.
 * - `applyBaseStyles: false` — `src/styles/tokens.css` owns the CSS-variable
 *   layer; the skill rewrites that file per creator.
 */
export default defineConfig({
  output: "static",
  // The skill MAY override `site` with the creator's final subdomain.
  site: "https://example.rippleugc.com",
  integrations: [
    react(),
    tailwind({ applyBaseStyles: false }),
  ],
  build: {
    // Inline small assets, emit the rest under _astro/.
    assets: "_astro",
  },
  vite: {
    build: {
      // Keep the JS payload small — this is a near-static brochure site.
      cssCodeSplit: false,
    },
  },
});
