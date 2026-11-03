import { notFound } from "next/navigation";

import { SelectFieldHarness } from "./SelectFieldHarness";

/**
 * Visual-verification harness — `components/ui/SelectField.tsx` in every mode
 * the select sweep uses: placeholder, a real "" option, option groups with a
 * disabled item, a pill override, and inside a SlideoutPanel and a Modal (the
 * open menu must paint above both). A raw shadcn Select, built the way
 * PlannerSlideout and VideosStep build theirs, sits beside it for comparison.
 *
 * `?open=slideout | modal` opens that overlay on load.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default async function SelectFieldHarnessPage({
  searchParams,
}: {
  searchParams?: Promise<{ open?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  const open = params?.open === "slideout" || params?.open === "modal" ? params.open : undefined;
  return <SelectFieldHarness open={open} />;
}
