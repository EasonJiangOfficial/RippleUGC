/**
 * Editor management folded into the unified /community/team page — this route
 * now redirects there (assignment management + invites live on the team page).
 */
import { redirect } from "next/navigation";

export default function CommunityEditorsRedirect() {
  redirect("/community/team");
}
