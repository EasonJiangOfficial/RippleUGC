import { notFound } from "next/navigation";
import { SelectSweepB9Harness } from "./Harness";

/**
 * Visual-verification harness for the select sweep's last batch (owner,
 * 2026-10-29: "the ui need to match"): Video Inspiration's creator filter, the
 * /marketplace sort pill, the admin
 * all-creators sort and the popular-creators sort, all now SelectField. Real components, stubbed fetch.
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function SelectSweepB9HarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <SelectSweepB9Harness />;
}
