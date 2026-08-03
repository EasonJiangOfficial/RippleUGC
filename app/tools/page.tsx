/**
 * /tools — thin redirect.
 *
 * The Tools hub page is retired. Its only live tab was Accounts, which after
 * the Auto Poster redesign (docs/plans/auto-poster-redesign-prd.md D5/D6) is a
 * MODAL on the Auto Poster rather than a tab or a page — so this redirects to
 * the Auto Poster with that modal open.
 *
 * The Portfolio + AI Video Feedback tools stay temporarily disabled (see
 * components/creator/CreatorToolsHub.tsx — wiring commented out pending
 * re-enable, NOT deleted).
 */
import { redirect } from "next/navigation";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

export default function ToolsPage() {
  redirect(ACCOUNTS_SURFACE_PATH);
}
