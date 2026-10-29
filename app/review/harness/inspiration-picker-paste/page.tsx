import { notFound } from "next/navigation";
import { Harness } from "./Harness";

/**
 * Visual-verification harness: the one reference picker, with its paste row
 * on every tab, in pick-only and attach mode (owner, 2026-10-28). See
 * `./Harness.tsx` for the query parameters.
 *
 * Gated out of production builds, so this route only exists under `next dev`.
 */
export default async function InspirationPickerPasteHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; deal?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const { mode, deal } = await searchParams;
  return (
    <Harness
      mode={mode === "attach" ? "attach" : "pick"}
      deal={deal === "none" ? "none" : deal === "off" ? "off" : "set"}
    />
  );
}
