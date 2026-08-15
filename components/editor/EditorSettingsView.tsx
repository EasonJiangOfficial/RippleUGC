"use client";

/**
 * components/editor/EditorSettingsView.tsx — THE EDITOR SETTINGS PAGE.
 *
 * Owner, verbatim: *"Also there should be a settings page for the editor
 * side. I already told you about the notification thing. Have notification
 * settings in there."*
 *
 * ═══ WHY A NEW, SEPARATE PAGE — NOT A FACET GROUP ON /settings ═══════════
 * `/settings` (app/settings/page.tsx) composes creator/brand/community facet
 * groups for account-holding sessions. An EDITOR/HEAD_EDITOR is a CONFINED
 * staff seat: `middleware.ts`'s editor gate bounces any request outside
 * `/editor/*` back to `/editor` (see app/editor/layout.tsx's own docblock),
 * so `/settings` is unreachable for a pure editor session and always was —
 * that confinement is the whole reason `EditorJobAlertCard` had to put its
 * toggle on the DASHBOARD in the first place (see that component's
 * docblock). This page is the confined surface's own settings home,
 * `/editor/settings`, inside the gate, not a bypass of it.
 *
 * ═══ SCOPE IS DELIBERATELY TIGHT ════════════════════════════════════════
 * Only Notifications exists today (Task 2's `emailOnNewJobs` toggle). The
 * page is structured — one Card-shaped section per concern, stacked in a
 * `max-w-3xl` column exactly like `/settings` — so a later section (e.g. a
 * payout-destination shortcut, though that already has its own page at
 * /editor/earnings) is a sibling `<Card>` away, not a redesign.
 *
 * Reuses the SAME card/section visual language as the creator/brand/community
 * settings surfaces (`components/settings/*Card.tsx`): a `Card` with an
 * icon chip + heading, one preference row per line. This is deliberately the
 * SAME component (`EditorNotificationsCard`) `app/editor/settings/page.tsx`
 * mounts and nothing invented for this page alone.
 */
import { PageHeader } from "@/components/ui/PageHeader";
import { Settings } from "lucide-react";
import { EditorNotificationsCard } from "@/components/settings/EditorNotificationsCard";

export function EditorSettingsView() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-6">
      <PageHeader
        icon={Settings}
        title="Settings"
        description="Manage your editor notification preferences."
      />
      <EditorNotificationsCard />
    </div>
  );
}
