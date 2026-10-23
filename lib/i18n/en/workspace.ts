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
 * ⚠️ THIS PARAGRAPH USED TO SAY THE APPLICATION ALWAYS RENDERS IN ENGLISH
 * "by definition", because an applicant has no `User.editorLocale`. THAT IS NO
 * LONGER TRUE, and it was the reason nobody noticed the whole `application.*`
 * and `become.*` block was translated four times over and shown to nobody.
 * `/become-editor` now mounts `EditorLocaleProvider persist={false}` and a
 * language selector: the applicant PICKS a language, it is held in
 * localStorage under the same key the workspace seeds from, and these strings
 * render in it. There is still no database row, which is all the flag means.
 *
 * `EditorApplicationSummary` is ALSO mounted in the ADMIN screen, which must
 * stay English, and does, because that screen is outside the provider.
 *
 * ⛔ NEVER TRANSLATED, AND THEREFORE NOT IN HERE: Ripple, Discord, Drive,
 * Google, PayPal, the language endonyms in lib/i18n/locales.ts (each is
 * ALREADY in its own script, which is the whole point of an endonym), every
 * `data-testid` value, the IANA timezone example "Europe/London", and the four
 * onboarding brief cards in app/editor/onboarding/steps.ts (outside this
 * group's files).
 *
 * ⚠️ TWO ENTRIES LEFT THAT LIST ON 2026-08-31. The COUNTRY NAMES and the
 * software / years / turnaround OPTION LABELS are now keyed here
 * ("application.country.*", "application.years.*", "application.software.*",
 * "application.turnaround.*"). The reason is `/become-editor`: it is read by an
 * APPLICANT, in the language they picked in the nav a moment earlier, and
 * "Pakistan" or "Less than a year" in English inside an otherwise-Urdu form is
 * exactly the string that stops somebody finishing the form. The English
 * `label` on each option in lib/editor/application.ts stays, because the ADMIN
 * review screen reads it outside any locale provider.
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
  "editorContact.waiting": "Waiting for an editor",
  "editorContact.editor": "Editor",
  "editorContact.unavailable": "Discord username unavailable",
  "editorContact.copyLabel": "Copy editor Discord mention",
  "editorContact.copied": "Copied",
  "editorContact.copy": "Copy mention",

  // ─── THE HAND-OFF NOTE (EditorNoteField, ReadOnlyPostDetail, PlannerViewerBoard)
  "handOffNote.fieldLabel": "Notes for your editor (optional)",
  "handOffNote.fieldPlaceholder": "Anything your editor should know: the hook, pacing, music, what to cut.",
  "handOffNote.fromCreator": "Notes from the creator",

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

  // ─── THE ACCOUNT MENU (components/layout/WorkspaceSidebar.tsx) ──────────
  // ⚠️ SHARED WITH /va, WHICH HAS NO PROVIDER. `useEditorT` returns the English
  // translator there, so the VA sidebar keeps rendering these exact strings.
  // Owner, 2026-08-28: the menu was the one piece of chrome still in English
  // for a Tagalog editor.
  "shell.account.menu": "User menu",
  "shell.account.settings": "Settings",
  "shell.account.darkMode": "Dark Mode",
  "shell.account.lightMode": "Light Mode",
  "shell.account.signOut": "Sign out",
  "shell.account.creator": "Creator",
  "shell.account.disableCreator": "Disable creator account",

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
  // ⚠️ THE COUNTRY NAMES ARE TRANSLATED NOW, and the docblock above used to
  // say they never would be. That was written when only an EDITOR (who has a
  // saved locale) read them. The APPLICANT reads them BEFORE any account
  // exists, in the language they just picked in the nav, and "Pakistan" in
  // Latin script inside an otherwise-Urdu form is the one word on the page
  // they may not be able to match to themselves. `COUNTRIES[].name` in
  // lib/i18n/locales.ts stays English: that is the ADMIN's and the log's copy.
  "application.country.US": "United States",
  "application.country.IN": "India",
  "application.country.PH": "Philippines",
  "application.country.PK": "Pakistan",
  "application.country.ID": "Indonesia",

  "application.portfolio.label": "Portfolio or reel links",
  "application.portfolio.help":
    "The one that decides it. A reel, a Drive folder, a channel: anywhere finished work of yours can be watched. Up to {max}.",
  "application.portfolio.linkLabel": "Portfolio link {index}",
  "application.portfolio.linkPlaceholder": "https://…",
  "application.portfolio.removeLink": "Remove link {index}",
  "application.portfolio.addLink": "Add another link",

  "application.years.label": "Years editing short-form video",
  // The option labels. They live on the arrays in lib/editor/application.ts as
  // `key`, beside the English `label` the ADMIN screen still reads. See that
  // file for why the key is a literal there rather than a template here.
  "application.years.UNDER_1": "Less than a year",
  "application.years.ONE_TO_TWO": "1 to 2 years",
  "application.years.THREE_TO_FIVE": "3 to 5 years",
  "application.years.FIVE_PLUS": "5 years or more",

  "application.software.label": "Primary software",
  "application.software.otherLabel": "Which other software",
  "application.software.otherPlaceholder": "Which one?",
  // ⛔ FIVE PRODUCT NAMES AND ONE WORD. CapCut is CapCut in every language, so
  // those five are IDENTICAL in all five catalogues on purpose. "Other" is the
  // one that is actually a word, and it is keyed alongside them rather than
  // reaching through a different mechanism than its neighbours.
  "application.software.CAPCUT": "CapCut",
  "application.software.PREMIERE_PRO": "Premiere Pro",
  "application.software.AFTER_EFFECTS": "After Effects",
  "application.software.DAVINCI_RESOLVE": "DaVinci Resolve",
  "application.software.FINAL_CUT": "Final Cut Pro",
  "application.software.OTHER": "Other",

  "application.capacity.label": "Videos you can turn around per week",
  "application.capacity.help":
    "Be realistic: this is what we match jobs against. Separately, Ripple lets you hold {max} jobs at a time, so a bigger number here means faster turnaround, not a longer queue.",
  "application.capacity.option": "{count} per week",

  "application.turnaround.label": "Typical turnaround on one video",
  "application.turnaround.help":
    "From taking the job to delivering it. Ripple's own deadline is {hours} hours. Answer honestly, we would rather know now.",
  "application.turnaround.UNDER_24H": "Under 24 hours",
  "application.turnaround.ONE_TO_TWO_DAYS": "1 to 2 days",
  "application.turnaround.TWO_TO_THREE_DAYS": "2 to 3 days",
  "application.turnaround.MORE_THAN_THREE_DAYS": "More than 3 days",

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
  // ⚠️ "rejected" AND "revoked" ARE DIFFERENT ANSWERS TO DIFFERENT QUESTIONS.
  // Rejected: we read your application and said no. Revoked: you WERE an
  // editor and that access was withdrawn. `applicationStateFor` returns both,
  // and until 2026-08-31 this card knew only one of them while the live page
  // knew both.
  "become.heading.rejected": "We are not moving forward",
  "become.none.intro":
    "Editors on Ripple take editing jobs from creators across the whole platform. Answer these and a person reads it by hand, usually within a day. You can join a specific brand or community later, on top of the general pool.",
  "become.pending.body":
    "We have your application. Every editor is approved by hand, so this takes a little time. You will get access to the editor workspace as soon as it goes through. Your Editor role in the Ripple Discord is added at the same moment. Until then the Discord shows you as a creator.",
  "become.pending.sentLabel": "What you sent",
  "become.pending.edit": "Change my answers",
  // ⚠️ THE CTA GOES TO ONBOARDING, NOT THE MARKETPLACE, AND THE SENTENCE HAD
  // TO CHANGE WITH IT. `requireEditor` (lib/editor/auth.ts) 403s an approved
  // editor who has not finished onboarding, and app/editor/layout.tsx bounces
  // them there, so "open the marketplace" was an instruction the product
  // refuses to carry out. The brief is the real next step.
  "become.approved.body":
    "You are approved and in the general Ripple pool. Finish the short brief and your job queue opens.",
  "become.approved.cta": "Open your onboarding",
  "become.revoked.body":
    "Editor access on this account is switched off. If you think that is a mistake, reply to any Ripple email and we will take a look.",
  "become.rejected.body":
    "Thanks for applying. We are not taking this one further right now.",
  "become.backToDashboard": "Back to your dashboard",

  // ─── SERVER REFUSALS, MAPPED BY STATE AND NOT BY TEXT ───────────────────
  // ⚠️ THE ROUTE'S OWN `error` STRINGS ARE ENGLISH AND ALWAYS WILL BE — an API
  // does not know who is reading. app/become-editor/page.tsx therefore maps
  // the 409 on the `state` the route also returns, which is a value, not
  // copy. Matching on the English SENTENCE would be a translation that breaks
  // the day somebody rewords the route.
  "become.error.alreadyApproved":
    "You are already an approved Ripple editor, so this application cannot be changed.",
  "become.error.alreadyReviewed":
    "This application has already been reviewed, so it cannot be changed. Reply to any Ripple email and we will take a look.",
  "become.error.generic": "Something went wrong. Try again.",
  "become.loading": "Loading",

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
  // ─── PUT THE PAGE AWAY / BRING IT BACK (owner, 2026-08-29) ──────────────
  // *"After the editor completes the onboarding they should be able to dismiss
  // the page and it should disappear"*. `onboarding.title` doubles as the NAV
  // ROW label (app/editor/layout.tsx) and the Settings card heading — one word,
  // one key, so the two can never disagree.
  "onboarding.title": "Onboarding",
  "onboarding.putAway.body":
    "Every step is done. Put this page away when you are finished with it. You can bring it back in Settings.",
  "onboarding.putAway.action": "Put onboarding away",
  "onboarding.bringBack.body":
    "You put onboarding away. Bring it back to check your setup.",
  "onboarding.bringBack.action": "Bring back",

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
  "course.empty": "No course content yet.",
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
  // Also lower case, and also a suffix: the person row renders
  // "1h 56m avg". The SERVER sends these metric labels already written
  // (app/api/editor/dashboard/route.ts), and the row re-keys them off the
  // English word; a label with no key renders whatever the server sent.
  "dashboard.person.avg": "avg",

  // ─── HOW LONG AN EDIT TOOK, AND HOW LONG AGO ────────────────────────────
  // ⚠️ `{duration}` ARRIVES ALREADY FORMATTED ("1h 56m", "45s") from
  // `formatDurationMs`. It is a figure, not a phrase: never translate it and
  // never re-format it inside a catalogue value.
  // The break count is a two-key pair chosen by the call site, and the
  // no-break case is its own whole sentence rather than a stem plus a tail.
  "timing.took": "took {duration}",
  "timing.tookWithBreak": "took {duration} · {count} break",
  "timing.tookWithBreaks": "took {duration} · {count} breaks",
  // The activity feed's relative stamp. Each band is one whole key: several of
  // these languages put the unit and the number the other way round.
  "activity.justNow": "Just now",
  "activity.minutesAgo": "{count}m ago",
  "activity.hoursAgo": "{count}h ago",
  "activity.daysAgo": "{count}d ago",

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


  // ─── THE ONBOARDING BRIEF CARDS (app/editor/onboarding/steps.ts) ────────
  // ⚠️ `steps.ts` IS SHARED WITH THE SERVER ROUTE (GET /api/editor/onboarding)
  // and stays the ONE authority on which steps exist and in what order. Only
  // the WORDS are keyed, mapped by step id at the call site, so the API and the
  // screen can still never disagree about the list itself.
  "onboarding.step.howWorkArrives.title": "How work reaches you",
  "onboarding.step.howWorkArrives.body":
    "Work reaches you two ways. A head editor can assign you a creator: their posts land in your queue when the creator hands their clips over, and you do nothing to get them. Or you open Marketplace in the sidebar and claim an open job yourself. Claiming opens up once you finish this page and the setup steps below it.",
  "onboarding.step.theRoundTrip.title": "The round trip",
  "onboarding.step.theRoundTrip.body":
    "Open a post, press Start, and it moves to In progress. When your cut is uploaded, press Finish. That sends the post back to the creator for feedback. Until you press Finish, the post is held and nothing publishes.",
  "onboarding.step.revisions.title": "Revisions come back to you",
  "onboarding.step.revisions.body":
    "A creator can ask for a revision. The post returns to your queue in the same place it was, with their notes attached. Read the notes before you re-open the timeline.",
  "onboarding.step.theBar.title": "The bar",
  "onboarding.step.theBar.body":
    "Match the creator's existing style, keep the hook in the first two seconds, and deliver inside the window you told us about in your application. If something blocks you, say so on the post rather than going quiet.",

  // ─── THE QUEUE BOARD (components/posts/PlannerViewerBoard.tsx) ──────────
  // The board an editor meets on /editor/dashboard. SHARED with the org-leader
  // team view (`viewerRole !== "EDITOR"`), which mounts outside the provider
  // and so keeps this English with no branch.
  "planner.empty.title": "Nothing to show yet",
  "planner.empty.editor":
    "When a creator hands a video off for editing, it shows up here.",
  "planner.empty.staff": "Posts your creators are working on will appear here.",
  // Counted pair chosen by the call site. See the "NO PLURAL ENGINE" note in
  // lib/i18n/catalogue.ts.
  "planner.count.one": "{count} post",
  "planner.count.many": "{count} posts",
  "planner.total": "{count} posts",
  "planner.reference.none": "No reference",
  "planner.openVideo": "Open video",
  "planner.startEditing": "Start editing",
  "planner.starting": "Starting…",
  "planner.deliver": "Send finished video",
  "planner.sending": "Sending…",
  "planner.showLess": "Show less",
  "planner.showAll": "Show all ({count})",
  "planner.openRow": "Open post details: {caption}",
  "planner.brand.uncategorized": "uncategorized",
  "planner.untitled": "(untitled)",
  // The creative-phase vocabulary. `PHASE_PILL_STYLES` (components/posts/
  // phase-pill-styles.ts) stays the authority on WHICH phases exist and how
  // they are painted; only the word is keyed, read by phase key, and a phase
  // with no key here falls back to that file's own label.
  "planner.phase.NOT_STARTED": "Not started",
  "planner.phase.FILMING": "Filming",
  "planner.phase.EDITING": "Editing",
  "planner.phase.FEEDBACK": "Feedback",
  "planner.phase.ERROR": "Publish error",
  "planner.phase.POSTED": "Posted",
  "planner.error.notYours":
    "Another editor owns this session, so this is no longer yours to send.",
  "planner.error.save": "Couldn't save that ({status}). Try again.",
  "planner.error.network": "Network error. Try again.",
  "planner.error.load": "Failed to load",

  // The editor sub-state tag (components/posts/ReadOnlyPostDetail.tsx
  // `EditorStateTag`) and the queue snapshot's own labels
  // (lib/editor/queue.ts `EDITOR_QUEUE_META`) are THE SAME VOCABULARY, so they
  // are one set of keys read by both call sites rather than two that can drift.
  "planner.state.notStarted": "Not started editing",
  "planner.state.inProgress": "Editing",
  "planner.state.done": "Done",

  // Revision-count buckets (lib/editor/edit-distribution.ts
  // `REVISION_BUCKET_LABELS`). The server sends the label already written; the
  // chart re-keys it BY INDEX, and an index it does not know renders whatever
  // the server sent. The DURATION buckets ("< 1h", "1-2h", "3h+") are numeric
  // and carry no word to translate, so they have no keys.
  "planner.revisions.none": "No revisions",
  "planner.revisions.one": "1 revision",
  "planner.revisions.many": "2+ revisions",

  // ─── THE DISCORD CARD (components/settings/DiscordConnectionCard.tsx) ────
  // ⚠️ ALSO MOUNTED ON THE CREATOR /settings PAGE, which is outside the
  // provider: `useEditorT` falls back to English there, so that surface is
  // byte-identical and its existing tests keep passing.
  // ⛔ "Discord" itself is a brand name and is NEVER keyed, here or anywhere.
  // Neither are the slash commands /remind and /note, which are typed literally
  // into Discord and would stop working if translated.
  // `{joinLink}` is a styled <a>, so the call site asks for the string WITHOUT
  // vars and splits on the token, exactly like "application.email.notice".
  "discord.description":
    "Connect your Discord account so the Ripple bot knows who you are when you use /remind and /note. Connecting does not open your private channels. Those are created after you {joinLink}.",
  "discord.joinLink": "join the Ripple server",
  "discord.checking": "Checking your Discord connection...",
  "discord.loadFailed": "We could not read your Discord connection just now.",
  "discord.retry": "Try again",
  "discord.connectedAs": "Connected as {name}",
  "discord.connectedGeneric": "Discord account connected",
  "discord.connectedOn": "Connected on {date}",
  "discord.connectedShort": "Connected",
  "discord.disconnect": "Disconnect",
  "discord.disconnect.title": "Disconnect this Discord account?",
  "discord.disconnect.body1":
    "The Ripple bot in Discord will stop knowing who you are, so /remind and /note will not work for you until you connect an account again. Your daily digest and alert messages in Discord are not affected, because those go to a whole channel.",
  "discord.disconnect.body2":
    "Disconnecting also frees this Discord account, so you or someone else can connect it to a Ripple account again.",
  "discord.disconnect.confirm": "Yes, disconnect",
  "discord.disconnect.working": "Disconnecting...",
  "discord.disconnect.cancel": "Cancel",
  "discord.notConfigured.title": "Discord connecting is not switched on yet",
  "discord.notConfigured.body":
    "This site does not have its Discord app set up, so there is nothing to connect to yet. You did nothing wrong.",
  "discord.notConnected":
    "Not connected. We only keep your Discord account id. We never post as you, and we do not store a Discord token. Private channels are created after you {joinLink}.",
  "discord.connect": "Connect Discord",

  // ─── THE OAUTH CONSENT SCREEN, NAMED BEFORE THE REDIRECT ─────────────────
  // Owner, 2026-08-29, after pressing Connect: *"it directed to here, it didnt
  // say it was inviting me to the server it was a oauth connection thing"*.
  // The start route asks for `identify guilds.join`, so Discord's own screen
  // says "Join servers for you" — true, but a surprise if our page never said
  // it was going to happen. This sits DIRECTLY under the button, in normal
  // weight, because the sentence that was already on the card sat off to one
  // side in grey and was read as decoration.
  "discord.consentNotice":
    "Discord will ask if we may join servers for you. That permission is us adding you to the Ripple server, and we use it for nothing else.",
  // ─── IN THE SERVER IS NOT THE SAME AS SET UP ─────────────────────────────
  // `guilds.join` puts a person in the guild with NO role and NO channels; the
  // Railway sweep (cron "*/10 * * * *" in worker/index.ts) grants the role and
  // creates the two private channels on its next tick. The owner connected a
  // second account and reported *"I dont see the new channel for me created"*,
  // which is this window and nothing being broken.
  // ⚠️ THE 10 IS THE CRON'S OWN NUMBER, guarded by
  // __tests__/discord-provision-sweep-interval-guard.test.ts.
  "discord.setupWait":
    "You are in the server straight away. Your role and your private channels are set up by a check that runs every 10 minutes, so give it a few minutes.",
  // The invite grants the role ON JOIN (see DEFAULT_DISCORD_EDITOR_INVITE_URL);
  // the automatic join does not. So the link is genuinely the faster route and
  // must not be buried, even though the button is the one we recommend.
  "discord.joinFaster":
    "In a hurry? Joining with the link above gives you your role at once.",

  // ─── WHICH HALF IS MISSING (the serverHalfPanel states) ──────────────────
  // These four were English literals in the component until 2026-08-29, which
  // left an editor reading Tagalog a panel in English.
  "discord.server.member.title": "You are in the Ripple server",
  "discord.server.member.body":
    "Your account is connected and you are in the server, so both halves are done and nothing here is holding up a payout.",
  "discord.server.setup.title": "You are in the server, we are still setting you up",
  "discord.server.setup.body":
    "Your account is connected and you are in the Ripple server, so nothing here is holding up a payout. Your role and your private channels are created by a check that runs every 10 minutes. Give it a few minutes; you do not have to do anything.",
  "discord.server.missing.title": "You have not joined the Ripple server yet",
  "discord.server.missing.body":
    "Your account is connected, but you are not in the Ripple server, and payouts stay closed until you are. Joining takes one click.",
  "discord.server.unknown.title": "We could not check the Ripple server",
  "discord.server.unknown.body":
    "Your account is connected. We could not ask Discord whether you are in the Ripple server, which is on us and not on you. Try again in a moment, or join by hand now.",

  // ─── THE RESOURCES LIBRARY (components/org/OrgResourcesPage.tsx) ────────
  // The READ-ONLY editor view of the org's shared materials. The AUTHORING
  // half of that component is org-leader only, mounted outside the provider,
  // and is deliberately not keyed.
  "resources.title": "Resources",
  "resources.description":
    "Materials your team has shared. Open or download anything here.",
  "resources.allResources": "All resources",
  "resources.empty.title": "Nothing here yet",
  "resources.empty.body":
    "Your team will add materials here. Once they do, you can open and download them from this page.",
  "resources.error.notFound":
    "That folder is no longer here. Go back to All resources.",
  "resources.loading": "Loading…",
  "resources.download": "Download",
  "resources.downloadTitle": "Download {title}",
  "resources.retry": "Try again",
  "resources.hidden.title": "Resources is turned off",
  "resources.hidden.body":
    "Your organisation has turned Resources off for your role. Ask an owner or manager to switch it back on.",
  // One sentence per REFUSAL CLASS, keyed off `ApiFailureKind`. A sentence the
  // SERVER wrote is rendered as it arrives and is not keyed: it is already the
  // only text specific enough to act on, and inventing a key for it would mean
  // guessing which server sentence a code stands for.
  "resources.error.unauthenticated":
    "Your session has expired. Sign in again to see Resources.",
  "resources.error.notEntitled":
    "You do not have access to Resources. Ask an owner or manager of your organisation.",
  "resources.error.refused":
    "Resources could not be opened. Nothing was changed.",
  "resources.error.server": "Something went wrong on our end. Try again in a moment.",
  "resources.error.network":
    "Could not reach the server. Check your connection and try again.",

} satisfies Namespace;
