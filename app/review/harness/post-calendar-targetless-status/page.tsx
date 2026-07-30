import { notFound } from "next/navigation";
import { PostCalendarTargetlessStatus } from "@/e2e/visual/harness-components/PostCalendarTargetlessStatus";

/**
 * Visual-verification harness — task #129, `PostCalendar`'s targetless-row
 * display. Gated out of production builds: `next build` / `next start` /
 * every Vercel deploy run with NODE_ENV=production, so this route only
 * exists under `next dev`.
 */
export default function PostCalendarTargetlessStatusHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return <PostCalendarTargetlessStatus />;
}
