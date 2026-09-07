import { EditorSettingsView } from "@/components/editor/EditorSettingsView";
import { discordEditorInviteUrl } from "@/lib/discord/community-config";

/**
 * /editor/settings — the editor workspace's own settings page.
 *
 * Owner, verbatim: "Also there should be a settings page for the editor
 * side. I already told you about the notification thing. Have notification
 * settings in there."
 *
 * Access is the /editor route-group guard (app/editor/layout.tsx — an
 * EDITOR/HEAD_EDITOR team seat). Everything underneath is scoped server-side
 * to `requireEditor()`'s SESSION user via /api/editor/job-alerts, the same
 * route the dashboard's job-alert card already uses.
 *
 * ⚠️ THE INVITE IS RESOLVED HERE, AND IT HAS TO BE. `DISCORD_EDITOR_INVITE_URL`
 * is a server env var, and everything below this line is a client component, so
 * a client cannot read it. Until 2026-08-29 the Discord card fell back to the
 * COMMUNITY invite on this page, which grants "UGC Creator" — so an editor who
 * joined from their own settings page landed with the creator role and had to
 * wait for the provisioning sweep to correct it, if they ever linked at all.
 */
export default function EditorSettingsPage() {
  return <EditorSettingsView discordInviteUrl={discordEditorInviteUrl()} />;
}
