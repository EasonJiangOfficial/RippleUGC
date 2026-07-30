import { notFound } from "next/navigation";
import { OrgResourcePickerStates } from "@/e2e/visual/harness-components/OrgResourcePickerStates";

/**
 * Visual-verification harness — the shared attachment picker
 * (`components/org/OrgResourcePicker.tsx`, #1166) in every selection state,
 * including an empty library and a 214-character title. Gated out of
 * production builds.
 */
export default function OrgResourcePickerHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return <OrgResourcePickerStates />;
}
