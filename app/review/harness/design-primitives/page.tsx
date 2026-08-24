import { notFound } from "next/navigation";

import { PrimitivesHarness } from "./PrimitivesHarness";

/**
 * Visual-verification harness — THE SHADCN PRIMITIVE KIT.
 *
 * Every primitive in `components/shadcn/**`, in every variant and every state
 * the design language defines: default, hover-equivalent, focus, disabled,
 * loading, error, empty. This is the page the redesign was screenshotted
 * against in light and dark at 1440px and 390px.
 *
 * Contract: docs/design/RIPPLE-LINEAR-SPEC.md.
 *
 * `?open=dialog | alert-dialog | sheet` forces one of the full-screen
 * overlays open on load, so a screenshot tool that cannot click can still
 * capture them. The smaller overlays (tooltip, popover, dropdown) are
 * rendered permanently open in their own section instead.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default async function DesignPrimitivesHarness({
  searchParams,
}: {
  // Next 16: searchParams is a Promise and must be awaited.
  searchParams?: Promise<{ open?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const params = await searchParams;
  return <PrimitivesHarness open={params?.open} />;
}
