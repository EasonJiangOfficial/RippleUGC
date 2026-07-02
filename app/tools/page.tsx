/**
 * /tools — folded into the Portfolio page (owner 2026-07-01): the only live
 * tool was Portfolio Maker, which the Portfolio page already fronts. Keep the
 * route as a redirect so old links/bookmarks land somewhere sensible.
 */
import { redirect } from "next/navigation";

export default function ToolsPage() {
  redirect("/dashboard/portfolio");
}
