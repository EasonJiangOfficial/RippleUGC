"use client";

import {
  buildBrandThemeCss,
  type BrandThemeColors,
} from "@/lib/brand-theme";

/**
 * Prop-driven brand theme `<style>` mount — THEME ONLY, no logo, no session.
 *
 * Renders the brand-color CSS overrides (design-system variables + Tailwind
 * blue remaps from `lib/brand-theme.ts`) for the lifetime of the component;
 * unmounting removes the `<style>` element so navigating away cleanly
 * restores the default Ripple look (no leaked CSS vars).
 *
 * Used on CREATOR-FACING brand surfaces (brand-sponsored campaign page,
 * community member view), where the brand's colors apply but the sidebar
 * keeps the RIPPLE logo — unlike the brand/community login experience, whose
 * logo swap lives separately in `components/layout/Sidebar.tsx` (brand
 * sessions only) and is untouched by this component.
 *
 * Renders nothing when there is no usable theme, so no-theme brands look
 * exactly like the default app.
 */
export const BrandThemeStyle = ({
  colors,
}: {
  colors: BrandThemeColors | null | undefined;
}) => {
  if (!colors) return null;
  const css = buildBrandThemeCss(colors);
  if (!css) return null;
  return <style data-brand-theme="" dangerouslySetInnerHTML={{ __html: css }} />;
};
