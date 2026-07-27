/**
 * /tools — thin redirect (UI cleanup batch 2).
 *
 * The Tools hub page is retired: Accounts management now lives as a tab on
 * the Auto Poster (/posts/create?tab=accounts), and the Portfolio + AI Video
 * Feedback tools are temporarily disabled (see
 * components/creator/CreatorToolsHub.tsx — wiring commented out pending
 * re-enable, NOT deleted).
 */
import { redirect } from "next/navigation";

export default function ToolsPage() {
  redirect("/posts/create?tab=accounts");
}
