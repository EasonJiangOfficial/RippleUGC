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
 * ═══ DISCORD LIVES HERE TOO (owner, 2026-08-27) ═════════════════════════
 * Verbatim: *"joining the discord should be in their settings too"*. It is the
 * SAME `DiscordConnectionCard` that has been mounted ungated at
 * app/settings/page.tsx — connect / connected-with-name-and-date / two-step
 * disconnect / all eleven `?discord=` callback statuses — not a second editor
 * copy of any of it. `returnTo` is what keeps the round-trip on this page:
 * without it the callback's editor default lands them on /editor/onboarding
 * and the card's own param strip walks them to /settings, which middleware
 * bounces. It sits ABOVE Notifications because it gates claiming and getting
 * paid, and a mail preference does not.
 *
 * ═══ SCOPE IS DELIBERATELY TIGHT ════════════════════════════════════════
 * ═══ LANGUAGE LIVES HERE (owner, 2026-08-27) ═══════════════════════════
 * Verbatim: *"also add a language selector in settings, hindi, tagalog,
 * indonesian, and pakastani that trnaslates everythign to their lagnguage on
 * editing side"*. It sits FIRST because it changes every other word on the
 * page, so a reader who cannot read the page yet needs to reach it before
 * anything else. The five options render in their own scripts; see
 * `EditorLanguageCard`.
 *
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
import { DiscordConnectionCard } from "@/components/settings/DiscordConnectionCard";
import { EditorNotificationsCard } from "@/components/settings/EditorNotificationsCard";
import { EditorLanguageCard } from "@/components/settings/EditorLanguageCard";
import { EditorOnboardingBringBackCard } from "@/components/editor/EditorOnboardingBringBackCard";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

/** This page's own path. See the docblock — the link round-trip returns here. */
const EDITOR_SETTINGS_PATH = "/editor/settings";

export function EditorSettingsView({
  /**
   * The Discord invite to offer. Resolved server-side by
   * app/editor/settings/page.tsx because it comes from a server env var.
   * Optional so existing tests and harnesses render unchanged.
   */
  discordInviteUrl,
}: { discordInviteUrl?: string } = {}) {
  const t = useEditorT("workspace");
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-6">
      <PageHeader
        icon={Settings}
        title={t("settings.title")}
        description={t("settings.description")}
      />
      <EditorLanguageCard />
      <DiscordConnectionCard returnTo={EDITOR_SETTINGS_PATH} inviteUrl={discordInviteUrl} />
      <EditorNotificationsCard />
      {/* ── Bring onboarding back ────────────────────────────────────────
          Owner, 2026-08-29: the onboarding page can be put away, so the undo
          has to live somewhere the editor can still reach. It renders NOTHING
          unless it has actually been put away — see the component. Last,
          because it is a recovery control and not a daily preference. */}
      <EditorOnboardingBringBackCard />
    </div>
  );
}
