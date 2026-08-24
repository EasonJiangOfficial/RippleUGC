import { notFound } from "next/navigation";
import { EditingJobsHarness } from "./Harness";

/**
 * Visual-verification harness — THE EDITING JOBS LIST, both viewers.
 *
 * Gated out of production builds, holds no data and makes no query, exactly
 * like every other page under `app/review/harness`. It exists so the creator
 * and the editor views can be screenshotted SIDE BY SIDE in light and dark at
 * 1440 and 390 without seeding two accounts, and so the loading, empty and
 * error states are looked at rather than assumed.
 */
export default function EditingJobsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <EditingJobsHarness />;
}
