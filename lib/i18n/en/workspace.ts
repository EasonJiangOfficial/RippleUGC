/**
 * ENGLISH — the `workspace` namespace: becoming an editor and living in the
 * shell. The application, onboarding, orgs, the creator folder view, the nav
 * and settings.
 *
 * OWNED BY GROUP 4 of the editor-translation split. Files in this namespace:
 *   components/editor/EditorApplicationForm.tsx
 *   components/editor/DriveFoldersCard.tsx
 *   components/editor/EditorOrgsView.tsx
 *   components/editor/BecomeEditorCard.tsx
 *   components/editor/EditorOnboardingView.tsx
 *   app/editor/[creatorId]/page.tsx
 *   app/editor/onboarding/page.tsx
 *   app/editor/layout.tsx
 *   components/editor/EditorApplicationSummary.tsx
 *   components/editor/EditorSettingsView.tsx
 *   app/editor/course/page.tsx
 *
 * ⚠️ THE APPLICATION IS READ BEFORE ANY LOCALE IS KNOWN. An applicant has no
 * `User.editorLocale` yet, so EditorApplicationForm / BecomeEditorCard /
 * EditorApplicationSummary render in English by definition. Their strings are
 * extracted for completeness; do not expect a translation to show there.
 * EditorApplicationSummary is ALSO mounted in the ADMIN screen
 * (app/admin/components/AdminEditorsTab.tsx), which must stay English — and
 * does, because that screen is outside `EditorLocaleProvider` and `useEditorT`
 * falls back to an English translator when it finds no provider.
 *
 * ⛔ NEVER TRANSLATED, AND THEREFORE NOT IN HERE: Ripple, Discord, Drive,
 * Google, PayPal, the country names and language endonyms in
 * lib/i18n/locales.ts, every `data-testid` value, the IANA timezone example
 * "Europe/London", the software / years / turnaround option labels (they live
 * in lib/editor/application.ts, outside this group), and the four onboarding
 * brief cards in app/editor/onboarding/steps.ts (outside this group's files).
 *
 * ⚠️ NO EM DASHES. `__tests__/copy/no-emdash-ui.test.ts` scans every string
 * literal in this directory, with no allowlist, because every value here is by
 * construction a sentence a user reads.
 *
 * ═══ A `{token}` THAT HAS TO BE A STYLED ELEMENT ═══════════════════════════
 * Two strings ("application.email.notice", "orgs.joined") put a token where the
 * design needs a `<span>`, not plain text. The call site asks for the string
 * WITHOUT vars, splits it on the token and drops the element in, so the
 * translator still chooses where the token goes. See those two call sites.
 */
import type { Namespace } from "../catalogue";

export const workspace = {
  // ─── THE SHELL (app/editor/layout.tsx) ──────────────────────────────────
  "shell.nav.dashboard": "Dashboard",
  "shell.nav.jobs": "Jobs",
  "shell.nav.marketplace": "Marketplace",
  "shell.nav.joinTeam": "Join a team",
  "shell.nav.earnings": "Earnings",
  "shell.nav.resources": "Resources",
  "shell.nav.assignments": "Assignments",
  "shell.nav.clients": "Your clients",
  "shell.role.editor": "Editor",
  "shell.role.headEditor": "Head editor",

  // ─── SHARED FAILURE COPY (two files say exactly this) ───────────────────
  "common.error.load": "Failed to load ({status})",
  "common.error.generic": "Something went wrong",

  // ─── THE APPLICATION FORM (EditorApplicationForm.tsx) ───────────────────
  "application.question.optional": "Optional",
  "application.email.notice":
    "We email {email} as soon as you're approved. That is your Ripple account address. Change it in Settings, not here.",
  "application.email.fallback": "your Ripple account email",
  "application.selectPrompt": "Choose…",

  "application.country.label": "Where are you based?",
  "application.country.help":
    "This sets the language your editor workspace opens in. You can change the language any time in Settings.",
  "application.country.placeholder": "Select a country",

  "application.portfolio.label": "Portfolio or reel links",
  "application.portfolio.help":
    "The one that decides it. A reel, a Drive folder, a channel: anywhere finished work of yours can be watched. Up to {max}.",
  "application.portfolio.linkLabel": "Portfolio link {index}",
  "application.portfolio.linkPlaceholder": "https://…",
  "application.portfolio.removeLink": "Remove link {index}",
  "application.portfolio.addLink": "Add another link",

  "application.years.label": "Years editing short-form video",

  "application.software.label": "Primary software",
  "application.software.otherLabel": "Which other software",
  "application.software.otherPlaceholder": "Which one?",

  "application.capacity.label": "Videos you can turn around per week",
  "application.capacity.help":
    "Be realistic: this is what we match jobs against. Separately, Ripple lets you hold {max} jobs at a time, so a bigger number here means faster turnaround, not a longer queue.",
  "application.capacity.option": "{count} per week",

  "application.turnaround.label": "Typical turnaround on one video",
  "application.turnaround.help":
    "From taking the job to delivering it. Ripple's own deadline is {hours} hours. Answer honestly, we would rather know now.",

  "application.discord.label": "Discord handle",
  "application.discord.help":
    "Ripple's editors work out of Discord. You have to link your Discord account after approval anyway, so this is how we find you in the server.",
  "application.discord.placeholder": "yourhandle",

  "application.niches.label": "Strongest niches or styles",
  "application.niches.help":
    "Fitness, finance, talking-head, gameplay, faceless: whatever you are fastest at.",
  "application.niches.placeholder": "e.g. fitness, talking-head, meme edits",

  "application.timezone.label": "Timezone",

  "application.notes.label": "Anything else we should know",
  "application.notes.placeholder": "Optional. Keep it short.",

  "application.submit.create": "Send my application",
  "application.submit.update": "Update my application",
  "application.footnote":
    "Every application is read by a person. Nothing here is public.",

  "application.error.portfolioRequired": "Add at least one link to your work.",
  "application.error.portfolioScheme":
    "Links must start with http:// or https://",
  "application.error.countryRequired": "Pick where you are based.",
  "application.error.pickOne": "Pick one.",
  "application.error.softwareRequired": "Pick at least one.",
  "application.error.softwareOther": "Tell us which software.",
  "application.error.discordRequired": "We need your Discord handle.",

  // ─── THE APPLICATION CARD (BecomeEditorCard.tsx) ────────────────────────
  "become.heading.none": "Edit for Ripple",
  "become.heading.pending": "Application received",
  "become.heading.approved": "You are a Ripple editor",
  "become.heading.revoked": "Editor access is off",
  "become.none.intro":
    "Editors on Ripple take editing jobs from creators across the whole platform. Answer these and a person reads it by hand, usually within a day. You can join a specific brand or community later, on top of the general pool.",
  "become.pending.body":
    "We have your application. Every editor is approved by hand, so this takes a little time. You will get access to the editor workspace as soon as it goes through.",
  "become.pending.sentLabel": "What you sent",
  "become.pending.edit": "Change my answers",
  "become.approved.body":
    "You are approved and in the general Ripple pool. Open the marketplace to claim your first job.",
  "become.approved.cta": "Go to the editor marketplace",
  "become.revoked.body":
    "Editor access on this account is switched off. If you think that is a mistake, reply to any Ripple email and we will take a look.",
  "become.backToDashboard": "Back to your dashboard",

  // ─── THE ANSWERS, READ BACK (EditorApplicationSummary.tsx) ──────────────
  "summary.empty":
    "No application on file. This editor was added directly by an admin.",
  "summary.row.portfolio": "Portfolio",
  "summary.row.experience": "Experience",
  "summary.row.software": "Software",
  "summary.row.capacity": "Capacity",
  "summary.row.turnaround": "Turnaround",
  "summary.row.discord": "Discord",
  "summary.row.niches": "Niches",
  "summary.row.timezone": "Timezone",
  "summary.row.notes": "Notes",
  "summary.portfolio.none": "No usable link.",
  // Two keys, one per plural form, chosen by the call site. See the "NO PLURAL
  // ENGINE" note in lib/i18n/catalogue.ts.
  "summary.portfolio.droppedOne":
    "{count} link was not http(s) and is not shown.",
  "summary.portfolio.droppedMany":
    "{count} links were not http(s) and are not shown.",
  "summary.software.other": "Other",
  "summary.capacity.one": "{count} video / week",
  "summary.capacity.many": "{count} videos / week",

  // ─── DRIVE FOLDERS (DriveFoldersCard.tsx) ───────────────────────────────
  "drive.title": "Drive folders",
  "drive.intro":
    "Change which Google Drive folders the auto-poster watches for this creator. The READY folder is the one videos are imported from; the RAW folder is never imported.",
  "drive.empty": "This creator has no Drive-watched UGC deals yet.",
  "drive.loading": "Loading Drive folders",
  "drive.status.active": "Auto-import active",
  "drive.status.paused": "Auto-import paused",
  "drive.status.notConnected": "Drive not connected, saves unverified",
  "drive.field.mainId": "Main folder ID",
  "drive.field.mainName": "Main folder name",
  "drive.field.readyId": "READY folder ID (import source)",
  "drive.field.readyName": "READY folder name",
  "drive.field.rawId": "RAW folder ID (never imported)",
  "drive.field.rawName": "RAW folder name",
  "drive.save": "Save folders",
  "drive.saved": "Drive folders updated",
  "drive.error.save": "Could not save Drive folders",

  // ─── JOIN A TEAM (EditorOrgsView.tsx) ───────────────────────────────────
  "orgs.title": "Join a team",
  "orgs.description":
    "Enter the team code your brand or community gave you to join their workspace.",
  "orgs.joined":
    "You've joined {name}. Your active workspace stays your original org unless an admin switches it.",
  "orgs.code.title": "Have a team code?",
  "orgs.code.subtitle":
    "Enter the code your brand or community gave you to join their team directly.",
  "orgs.code.label": "Team code",
  "orgs.code.submit": "Join",
  "orgs.error.invalidCode":
    "That code isn't valid. Double-check it with your team.",
  // ⚠️ RE-PUNCTUATED, NOT REWORDED. These two carried an em dash where they
  // sat in a plain object literal, which this guard never reached; a catalogue
  // value IS reached, so the dash became a full stop. No test read either one.
  "orgs.error.codeExpired":
    "This code has expired. Ask your team for a new one.",
  "orgs.error.codeRevoked":
    "This code is no longer active. Ask your team for a new one.",
  "orgs.error.codeExhausted": "This code has already reached its use limit.",
  "orgs.error.alreadyMember": "You're already a member of that team.",
  "orgs.error.crossOrgConflict":
    "You already have a seat on another Ripple team and can hold only one editor workspace. Ask an admin to resolve your seats first.",
  "orgs.error.joinFailed": "Could not join with that code. Try again.",
  "orgs.error.network": "Network error. Please try again.",

  // ─── ONBOARDING (EditorOnboardingView.tsx + /editor/onboarding) ─────────
  "onboarding.loading": "Loading your onboarding checklist",
  "onboarding.error.body":
    "Could not load your onboarding checklist. Refresh to try again.",
  "onboarding.error.retry": "Try again",
  "onboarding.checklist.title": "Your checklist",
  "onboarding.checklist.complete":
    "You're all set: you can claim jobs from the marketplace.",
  "onboarding.checklist.incomplete":
    "Finish everything below before you can claim a job from the marketplace.",
  "onboarding.discord.title": "Join the Ripple Discord",
  "onboarding.discord.done":
    "You're in the Ripple Discord. Your editor role and private channel are set up.",
  "onboarding.page.title": "Get set up as a Ripple editor",
  "onboarding.page.intro":
    "Read the four cards below, then finish the checklist. You can claim jobs once the checklist is done.",
  "onboarding.page.stepsLabel": "How editing works at Ripple",
  "onboarding.page.loading": "Loading",
  "onboarding.page.acknowledged": "You have read this.",
  "onboarding.page.acknowledge": "I have read this",
  "onboarding.page.error": "Something went wrong. Try again.",

  // ─── ONE CREATOR'S PLANNER (app/editor/[creatorId]/page.tsx) ────────────
  "creator.error.notAssigned": "This student isn't assigned to you.",
  "creator.loading": "Loading this student",
  "creator.tile.inEditing": "In editing",
  "creator.tile.videosEdited": "Videos edited (30d)",
  "creator.tile.avgEditTime": "Avg edit time",
  "creator.tile.inEditingNow": "In editing now",

  // ─── SETTINGS (EditorSettingsView.tsx) ──────────────────────────────────
  "settings.title": "Settings",
  "settings.description":
    "Your language, your Discord connection and your notification preferences.",

  // ─── THE EDITOR COURSE (app/editor/course/page.tsx) ─────────────────────
  "course.loading": "Loading course",
  // ─── THE LANGUAGE CARD (components/settings/EditorLanguageCard.tsx) ─────
  // ⚠️ The five ENDONYMS (English, हिन्दी, Tagalog, اردو, Bahasa Indonesia)
  // and the country names come from lib/i18n/locales.ts and are NEVER keyed:
  // somebody who needs the Hindi option cannot necessarily read the word
  // "Hindi". "settings.language.notReady" takes the endonym as `{language}`
  // so the untranslated marker localises while the name itself does not.
  "settings.language.title": "Language",
  "settings.language.rowLabel": "Your editor workspace language",
  "settings.language.help":
    "This changes the words on your editor pages only. Video briefs, names and links stay exactly as they were written.",
  "settings.language.error.save": "Could not save that. Try again.",
  "settings.language.notReady": "{language} (not translated yet)",

  // ─── THE NOTIFICATIONS CARD (EditorNotificationsCard.tsx) ───────────────
  // ⚠️ "settings.notifications.email.label" is asserted VERBATIM in English by
  // components/settings/__tests__/EditorNotificationsCard.test.tsx, which
  // renders the card outside the provider. Its English value must not drift.
  "settings.notifications.title": "Notifications",
  "settings.notifications.error.load":
    "Could not load your notification preferences. Reload the page to try again.",
  "settings.notifications.email.label": "Email me when a new job is posted",
  "settings.notifications.email.help":
    "One email per job, sent to every editor who can claim it. Turn this off to stop the emails and keep everything else the same.",

  // ─── THE NOTIFICATION INBOX (components/notifications/NotificationInbox.tsx)
  // Product-wide component: it is mounted INSIDE the editor provider for an
  // editor and OUTSIDE any provider for a creator, so `useEditorT` falls back
  // to English there. Two keys for "Notifications" on purpose: one names the
  // bell BUTTON, the other is the panel HEADING, and a translator may want an
  // imperative for the first and a noun for the second.
  // The two OS-notification titles are a counted pair chosen by the call site
  // (see the "NO PLURAL ENGINE" note in lib/i18n/catalogue.ts). Notification
  // BODIES come from the API and are not keyed here.
  "inbox.bell": "Notifications",
  "inbox.title": "Notifications",
  "inbox.markAllRead": "Mark all read",
  "inbox.empty": "No notifications yet",
  "inbox.loading": "Loading notifications",
  "inbox.osTitle.one": "New notification",
  "inbox.osTitle.many": "{count} new notifications",

  // ─── SHARED OVERLAY CHROME (components/ui/Modal.tsx, SlideoutPanel.tsx) ──
  // Both components keep the hard-coded English "Close" as the DEFAULT of a
  // new optional `closeLabel` prop, so no creator surface changes. This key is
  // what an editor-side caller passes. No caller passes it yet.
  "overlay.close": "Close",

  // ─── THE EDITOR DASHBOARD (components/workspace/dashboard/**) ───────────
  // `/editor/dashboard` is a four-line wrapper around `EditorDashboardView`,
  // so this whole block is the FIRST page an editor lands on. The other files
  // in that directory are SHARED with the VA surface, the org-leader team
  // views and a review harness, none of which mount `EditorLocaleProvider`:
  // `useEditorT` returns the English translator there, so those callers keep
  // rendering byte-identical English with no branch and no prop.
  //
  // ⛔ VaDashboardView.tsx / VaShiftCard.tsx are deliberately NOT keyed. They
  // are mounted only from `app/va/**`, which has no provider above it, so a
  // key for them would resolve to English forever.

  // The greeting is ONE key per time band with a {name} token, chosen by the
  // call site. Never a greeting glued to a name: several languages put the
  // name first, and a split pair cannot express that.
  "dashboard.greeting.morning": "Good morning, {name}",
  "dashboard.greeting.afternoon": "Good afternoon, {name}",
  "dashboard.greeting.evening": "Good evening, {name}",
  "dashboard.subtitle":
    "Your editing workspace: throughput and queue at a glance.",

  "dashboard.period.label": "Time period",
  "dashboard.period.7d": "7 days",
  "dashboard.period.30d": "30 days",
  "dashboard.period.90d": "90 days",

  // ⚠️ EVERY WINDOWED LABEL IS ONE KEY WITH A {period} TOKEN, never a label
  // glued to a window. "Earned" + "(30d)" concatenated at the call site gives
  // a translator no way to reorder or re-case either half. `{period}` is the
  // raw selector value (7d / 30d / 90d), which is not translated.
  "dashboard.tile.earned": "Earned ({period})",
  "dashboard.tile.videosEdited": "Videos edited",
  "dashboard.tile.avgEditTime": "Avg edit time",
  "dashboard.tile.inEditing": "In editing",

  "dashboard.section.throughput.eyebrow": "Throughput",
  "dashboard.section.throughput.title": "Edits and queue",
  "dashboard.section.quality.eyebrow": "Quality",
  "dashboard.section.quality.title": "Where the time goes",
  "dashboard.section.record.eyebrow": "Record",
  "dashboard.section.record.title": "What you have finished",
  "dashboard.section.clients.eyebrow": "Clients",
  "dashboard.section.clients.title": "Assigned clients ({count})",

  "dashboard.trend.title": "Edits completed ({period})",
  "dashboard.trend.emptyHint":
    "Each day you finish an edit adds a point to this line.",

  // The queue is a LIVE snapshot and deliberately carries no {period}.
  "dashboard.queue.title": "Queue snapshot",
  "dashboard.queue.emptyHint":
    "Videos waiting on you, in editing, or in revision appear here as they arrive.",
  "dashboard.queue.emptyDefault": "Queue is empty",
  "dashboard.queue.centerLabel": "Queue total",
  "dashboard.queue.total": "{count} total",
  "dashboard.queue.notStarted": "Not started editing",

  "dashboard.editTime.title": "Edit time spread, net of breaks ({period})",
  "dashboard.editTime.emptyHint":
    "Every finished edit adds to this, net of any breaks you took.",
  "dashboard.revisions.title": "Revisions per edit ({period})",
  "dashboard.revisions.emptyHint":
    "This fills in once creators start sending edits back for changes.",

  "dashboard.distribution.sampleNoun": "finished edits",
  "dashboard.distribution.sampleCount": "{count} {noun}",
  "dashboard.distribution.thin": "Not enough data to show a spread yet.",
  "dashboard.distribution.thinNeeded": "{count} of {min} {noun} needed",
  "dashboard.distribution.tooltipUnit": "edits",

  "dashboard.byClient.title": "By client ({period})",
  "dashboard.byClient.empty": "No client activity yet",
  "dashboard.byClient.emptyHint":
    "Each creator you finish an edit for in this window shows up here with their count.",

  "dashboard.person.emptyDefault": "No data yet",
  "dashboard.person.total": "Total",
  // Lower case on purpose: it sits inside a stat row under a client's name.
  "dashboard.person.inEditing": "in editing",

  "dashboard.activity.title": "Recent activity",
  "dashboard.activity.empty": "No recent activity",
  "dashboard.activity.emptyHint":
    "Edits you start and finish are logged here, newest first.",

  // The hand-back card. Its window is FIXED at the server's release window and
  // never follows the period selector, so `{days}` comes off the payload and
  // each sentence is one whole key rather than a phrase plus a stitched-in
  // "last N days" fragment.
  "dashboard.handback.label": "Handed back (last {days} days)",
  "dashboard.handback.none": "No jobs finished or handed back yet.",
  "dashboard.handback.count": "{releases} of {decided} jobs",
  "dashboard.handback.rate":
    "{pct}% of the jobs you finished or handed back in the last {days} days.",
  "dashboard.handback.note":
    "This one card always covers the last {days} days. It does not follow the period selector above.",

  "dashboard.clients.empty": "No clients assigned yet",
  "dashboard.clients.emptyHint":
    "Once your brand or community assigns a client to you, they show up here.",

  // One page, one phrase for nothing: the trend chart, the queue donut and
  // both distributions all say exactly this.
  "dashboard.empty.noDataForPeriod": "No data for this period",

  "dashboard.error.dashboard": "Dashboard failed ({status})",
  "dashboard.error.students": "Failed to load students ({status})",
  "dashboard.error.performance": "Failed to load performance ({status})",

} satisfies Namespace;
