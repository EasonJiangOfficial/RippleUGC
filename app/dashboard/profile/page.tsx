/**
 * /dashboard/profile — permanent redirect to the Portfolio settings editor.
 */
import { redirect } from "next/navigation";

export default function DashboardProfilePage() {
  redirect("/dashboard/portfolio");
}
