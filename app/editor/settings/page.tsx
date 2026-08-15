import { EditorSettingsView } from "@/components/editor/EditorSettingsView";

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
 */
export default function EditorSettingsPage() {
  return <EditorSettingsView />;
}
