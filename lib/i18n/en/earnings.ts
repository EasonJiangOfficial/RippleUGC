/**
 * ENGLISH — the `earnings` namespace: getting paid, and being staffed. Pay
 * history, the tax form, the payout destination, escalations, assignments.
 *
 * OWNED BY GROUP 3 of the editor-translation split. Files in this namespace:
 *   components/editor/EditorTaxFormCard.tsx           (28 keys, `tax.*`)
 *   components/editor/EditorEarningsView.tsx          (23, `withdraw.*` `history.*`)
 *   components/editor/EditorManager.tsx               (22, `staff.*`)
 *   components/editor/EditorPayoutDestinationCard.tsx (10, `payout.*`)
 *   components/editor/EditorEarningsCalendar.tsx      (2,  `calendar.*`)
 *   app/editor/assignments/page.tsx                   (2,  `assignments.*`)
 *   app/editor/overall/page.tsx                       (0 — a bare redirect)
 *   app/editor/earnings/page.tsx                      (0 — mounts one view)
 *   components/editor/EscalationInbox.tsx             (0 — see below)
 *   components/editor/CreatorEditorRoster.tsx         (0 — see below)
 *
 * ⛔ CreatorEditorRoster.tsx AND EscalationInbox.tsx ARE DELIBERATELY ABSENT.
 * Neither is an editor surface. The roster is mounted only from
 * components/settings/CreatorSettingsSections.tsx — a CREATOR reading their own
 * settings in English — and it is read as SOURCE TEXT by
 * __tests__/components/editor-controls-placement.guard.test.ts. The inbox has
 * no production mount at all; the only reference outside its own file and test
 * is a comment in EditorMarketplaceBoard.tsx. Both were walked (6 and 36
 * user-visible strings) and both were left in English on purpose. Do not
 * "finish" them: extracting a surface nobody reads is work nobody reads.
 *
 * ⚠️ EditorManager.tsx IS SHARED WITH THE ORG LEADER SIDE
 * (components/team/OrgTeamPageView.tsx, /brand/team and /community/team). That
 * side is OUTSIDE `EditorLocaleProvider`, so `useEditorT` there resolves to the
 * default locale and renders exactly these English strings. The org leader
 * stays English for free; nothing in that component branches on surface.
 *
 * ⛔ NEVER TRANSLATE, and so never a key here: Ripple, Wise / PayPal, Stripe, Discord,
 * the IRS, W-9, W-8BEN and W-8BEN-E, currency codes, money amounts, file-format
 * names, every `data-testid` value, and every string the SERVER sends already
 * written (`discord.message`, `discord.actionLabel`, `statusLabel`,
 * `cancelReason`, `forms[].who`, and any `error` off a failed response).
 *
 * ⚠️ THE `Error: ` PREFIX IS CODE, NOT COPY. EditorEarningsView colours its
 * banner by `banner.startsWith("Error")`, and the text after that prefix is
 * usually the server's own English sentence. Translating the marker would paint
 * a real failure in the success colour for every non-English reader, so the
 * prefix stays a literal at each call site and only the fallback sentence after
 * it lives here.
 */
import type { Namespace } from "../catalogue";

export const earnings = {
  // ═══ THE BALANCE AND THE ASK (EditorEarningsView) ════════════════════════
  "withdraw.loading": "Loading your earnings",
  "withdraw.loadFailed": "Could not load your earnings. Refresh to try again.",
  "withdraw.available.title": "Available to withdraw",
  // ⚠️ BOTH UNITS, ALWAYS. A bare number is read in whichever unit the reader
  // already had in mind, and an editor earns credits but is paid dollars.
  "withdraw.available.rate": "{credits} credits · 1 credit = $1.00",
  // ⚠️ SAME SHAPE AS `tax.who` ABOVE. `statusLabel` arrives from the server
  // (lib/editor/withdrawal.ts `EDITOR_WITHDRAWAL_STATUS_LABELS`) so this card
  // and the admin queue can never call one row two things; the view re-keys it
  // off the STORED `status`, and an unknown status still renders the server's
  // own word rather than being hidden behind a guess.
  "withdraw.status.REQUESTED": "Pending",
  "withdraw.status.SETTLED": "Paid",
  "withdraw.status.CANCELLED": "Cancelled",
  "withdraw.minimum.shortfall": "Minimum ${minimum}. ${shortfall} more to go.",
  "withdraw.minimum.met": "Over the ${minimum} minimum.",
  "withdraw.amount.label": "How much (credits)",
  "withdraw.amount.hint.floor": "At least ${minimum} to request.",
  "withdraw.amount.hint.range": "${minimum} to ${available}, two decimals max.",
  "withdraw.cta": "Request ${amount}",
  "withdraw.requesting": "Requesting",
  // ⛔ NEVER "your money is on its way". Requesting emails the owner; a person
  // pays by hand, whenever they get to it.
  "withdraw.notInstant":
    "Requesting does not send money. Someone pays your Wise / PayPal by hand and marks it done.",
  "withdraw.banner.requested":
    "Requested ${amount}. Ripple has been asked to pay you. You will be paid to {masked} by hand, so it is not instant.",
  "withdraw.error.requestFailed": "Could not send that request",
  "withdraw.error.network": "network problem, nothing was requested.",

  // ═══ THE ONE OPEN REQUEST ════════════════════════════════════════════════
  "withdraw.open.asked": "You have asked for ${amount}.",
  "withdraw.open.requestedOn":
    "Requested {date} · going to {masked}. Paid by hand, so it is not instant.",
  // ⚠️ THE MONEY IS STILL THEIRS — owner 2026-08-28: an open request must not
  // reduce the balance until he has approved the payout. So this sentence says
  // "waiting for approval", NEVER "held" or "deducted". {available} is the FULL
  // balance and {held} is the slice of it awaiting approval — the two figures
  // overlap on purpose, so the copy must not read as though they add up.
  // And why there is no second form: a dead button with no explanation reads as
  // a broken product.
  "withdraw.open.held":
    "Your balance is still ${available}. Nothing has been taken out. ${held} of it is waiting for Ripple to approve and pay it, and it only comes off once it is paid. You can only have one request open at a time: once it is paid or cancelled you can ask for the rest.",

  // ═══ THE LEDGER (EditorEarningsView) ═════════════════════════════════════
  "history.title": "Withdrawal history",
  "history.empty": "No withdrawal requests yet.",
  // One WHOLE line per outcome rather than a stem plus a glued-on tail: the
  // date and the verb swap places in several of the languages this ships to.
  "history.requestedOn": "Requested {date}",
  "history.requestedAndPaid": "Requested {date} · Paid by hand {settled}",
  "history.requestedAndCancelled": "Requested {date} · Cancelled {cancelled}",
  "history.reason": "Reason: {reason}",

  // ═══ WHERE THE MONEY GOES (EditorPayoutDestinationCard) ══════════════════
  "payout.title": "Where you get paid",
  "payout.change": "Change",
  "payout.method.label": "Payment method",
  "payout.email.label": "Your {method} email",
  "payout.save": "Save",
  "payout.saving": "Saving",
  "payout.cancel": "Cancel",
  // ⚠️ Both facts are load-bearing: the mask explains why you never see the
  // whole address, and the typo warning is the only thing standing between an
  // editor and paying a stranger.
  "payout.maskNote":
    "Always shown partly hidden, including to you. Payments are sent by hand, so a typo means somebody else gets your money.",
  "payout.banner.saved": "Saved. Payments will be sent to {masked}.",
  "payout.error.saveFailed": "Could not save that address",
  "payout.error.network": "network problem, nothing was saved.",

  // ═══ THE TAX CERTIFICATE (EditorTaxFormCard) ═════════════════════════════
  "tax.title": "Your tax form",
  "tax.loadFailed": "Could not load your tax form status. Refresh to try again.",
  "tax.status.onFile": "{label} on file",
  "tax.status.onFileSince": "{label} on file since {date}",
  "tax.status.none":
    "No form on file yet. You can keep earning, but withdrawals stay blocked until it is.",
  "tax.status.mismatch":
    "You changed your answer to the US-person question since filing this. Please upload the form that matches your new answer. The old one stays on file for payments already made.",
  // ⚠️ WHY, BEFORE WHAT. An editor in Manila asked for an IRS form will
  // reasonably read it as "you want me to pay US tax". Every clause here is
  // the answer to that: the form comes BEFORE the first payment, outside the
  // US it is a W-8BEN, it certifies you are NOT a US person, and it never
  // reaches the IRS.
  "tax.why":
    "One signed form must be on file before your first payment, not after. Outside the US that form is a W-8BEN: it certifies you are not a US person, is never sent to the IRS, and Ripple simply keeps it.",
  "tax.needDestination":
    "Add your Wise / PayPal email first: the tax question is part of setting up where you get paid.",
  "tax.usPerson.question": "Are you a US person?",
  "tax.usPerson.hint": "(US citizen, US resident, or US company)",
  "tax.usPerson.yes": "US person",
  "tax.usPerson.no": "Non-US person",
  // ⚠️ THE SERVER SENDS `forms[].who` ALREADY WRITTEN, and it stays that way:
  // the payload is the authority on WHICH forms are offered. The card re-keys
  // the sentence BY `formType`, and a form type with no key here renders
  // exactly what the server sent. "US person", "W-9", "W-8BEN" and "W-8BEN-E"
  // name real IRS documents and are never translated inside these sentences.
  "tax.who.W9": "A US person (US citizen, resident, or US-formed entity).",
  "tax.who.W8BEN": "An individual who is not a US person.",
  "tax.who.W8BENE": "A company or other entity that is not a US person.",
  "tax.step1.title": "1 · Get the blank form and sign it",
  "tax.form.blankLink": "Form {label} (PDF, from the IRS)",
  "tax.form.instructions": "Instructions",
  // ⛔ Ripple hosts no blank form and says so. A Ripple-rendered lookalike
  // would mean an editor signs something that is not the IRS's document.
  "tax.form.irsNote":
    "These open the IRS's own website. Ripple does not host or fill in tax forms, and cannot give you tax advice.",
  "tax.step2.title": "2 · Upload your signed copy",
  "tax.form.filing": "I am filing {label}",
  "tax.upload.label": "Upload your signed tax form",
  // ⚠️ The formats and the privacy rule, beside the control they apply to.
  "tax.upload.note":
    "A PDF, or a clear photo of the signed page (JPEG, PNG or HEIC). Ripple does not show it back to you: only staff can open it, every open is recorded, and uploading a new one replaces it.",
  "tax.working": "Working",
  "tax.workingEllipsis": "Working…",
  "tax.banner.received":
    "Got it. Your signed form is on file. You can request a withdrawal once you are over the minimum.",
  "tax.error.answerFailed": "Could not save that answer",
  "tax.error.uploadStartFailed": "Could not start that upload",
  "tax.error.uploadFailed": "the upload did not finish. Try again.",
  "tax.error.saveFormFailed": "Could not save that form",
  "tax.error.networkSave": "network problem, nothing was saved.",
  "tax.error.networkUpload": "network problem, nothing was uploaded.",

  // ═══ THE MONTH OF PAY (EditorEarningsCalendar) ═══════════════════════════
  "calendar.loading": "Loading earnings calendar",
  "calendar.loadFailed": "Could not load your earnings calendar",

  // ═══ BEING STAFFED (EditorManager — ALSO the org leader's team page) ═════
  "staff.title": "Video editors",
  "staff.blurb":
    "Invite an editor and assign the students whose editing videos they work on. An editor only ever sees their assigned students' videos in the editing phase, never money.",
  "staff.assignments.title": "Student assignments",
  "staff.invite.title": "Invite an editor",
  "staff.invite.namePlaceholder": "Name (optional)",
  "staff.invite.cta": "Invite",
  "staff.preferences.title": "Student editor preferences",
  "staff.preferences.blurb":
    "Legacy saved preferences (if any). Editors are assigned by leaders, not chosen by creators.",
  "staff.preferences.unknownEditor": "Unknown editor",
  "staff.empty.rosterTab": "No editors yet. Invite one on the Roster tab to get started.",
  "staff.empty.above": "No editors yet. Invite one above to get started.",
  // TWO KEYS, ONE TERNARY AT THE CALL SITE — the split the catalogue prescribes
  // instead of a plural engine. See lib/i18n/catalogue.ts.
  "staff.editor.studentCount.one": "{count} student",
  "staff.editor.studentCount.many": "{count} students",
  "staff.editor.noStudents": "No students assigned.",
  "staff.editor.unassign": "Unassign student",
  "staff.editor.assignPlaceholder": "Assign a student…",
  "staff.error.loadFailed": "Failed to load ({status})",
  "staff.error.generic": "Something went wrong",
  "staff.error.inviteFailed": "Could not invite editor",
  "staff.error.assignFailed": "Could not assign",
  "staff.error.unassignFailed": "Could not unassign",

  // ═══ /editor/assignments ═════════════════════════════════════════════════
  "assignments.title": "Student assignments",
  "assignments.blurb": "Assign creators to editors on your team.",

  // ═══ THE SHARED MONEY CALENDAR (components/finances/EarningsCalendar.tsx) ═
  // ⚠️ ONE COMPONENT, TWO AUDIENCES. This file is ALSO the CREATOR's
  // /finances calendar and the two /review/harness fixtures, and every one of
  // those sits OUTSIDE `EditorLocaleProvider`, where `useEditorT` resolves to
  // the default locale and renders exactly these English strings. Same
  // property EditorManager.tsx relies on for the org leader. Nothing branches
  // on surface; the creator stays English for free.
  //
  // ⛔ NO DATE, MONEY OR COUNT IS ASSEMBLED HERE. The component formats the
  // month heading, the day figures and the highlight dates and passes them in
  // as tokens, so a sentence is never split into fragments around a value.
  "calendar.title": "Earnings calendar",
  "calendar.subtitle": "Accrued per day · {month}",
  "calendar.overTime.title": "Earnings over time",
  "calendar.overTime.subtitle": "Weekly earnings",
  "calendar.overTime.empty": "No earnings in this window",
  "calendar.overTime.emptyHint": "Widen the range to reach older posts.",
  "calendar.error.loadFailed": "Failed to load calendar",

  // The month pager and the Calendar | Over time switch.
  "calendar.tabs.ariaLabel": "Earnings view",
  "calendar.tab.calendar": "Calendar",
  "calendar.tab.overTime": "Over time",
  "calendar.pager.ariaLabel": "Month",
  "calendar.pager.prev": "Previous month",
  "calendar.pager.next": "Next month",

  // ⚠️ THE WEEKDAY STRIP IS ONE INITIAL PER COLUMN, and English repeats two of
  // them (S, T). Seven keys, one per weekday, so a language that does not
  // repeat can say so: never six keys with one reused.
  "calendar.weekday.sun": "S",
  "calendar.weekday.mon": "M",
  "calendar.weekday.tue": "T",
  "calendar.weekday.wed": "W",
  "calendar.weekday.thu": "T",
  "calendar.weekday.fri": "F",
  "calendar.weekday.sat": "S",

  // ⚠️ THE `$0` IS AN EXAMPLE, NOT AN AMOUNT. It is the figure we refuse to
  // print for a day nobody measured, so it stays inside the sentence.
  "calendar.legend":
    "Paid days use the money tint. Today has the primary ring. A missing reading shows as a dash, not $0.",

  // The little count on a day tile. TWO KEYS, ONE PER AUDIENCE: a creator
  // posts, an editor delivers jobs.
  "calendar.dayCount.posts": "{count} posts",
  "calendar.dayCount.jobs": "{count} jobs",

  // The sidebar stats. Views and the top video are CREATOR ONLY: an editor has
  // no view count, so those tiles are absent rather than dashed.
  "calendar.stat.viewsToday": "Views today",
  "calendar.stat.postsToday": "Posts today",
  "calendar.stat.jobsToday": "Jobs today",
  "calendar.stat.avgPerVideo": "Avg / video",
  "calendar.stat.avgPerJob": "Avg / job",
  "calendar.stat.thisMonth": "This month",
  // Money Lost (owner, 2026-10-17): an ESTIMATE of earnings missed by
  // posting under the daily target. CREATOR ONLY: the editor model carries no
  // targets, so none of these render there. {amount} arrives formatted.
  "calendar.stat.lostThisMonth": "Lost this month",
  "calendar.day.lostCue": "lost",
  "calendar.day.lossAria": "{amount} lost",
  "calendar.nudge.today": "Post {count} more today or lose {amount}",
  "calendar.loss.estimate": "Estimated from your average pay per video on each deal. With no history yet, it uses the deal's pay terms, your other deals, or Ripple's average.",
  "calendar.byDeal.title": "By UGC Deal",
  "calendar.byDeal.empty": "No deal earnings in this month.",

  // The highlight blocks under the grid.
  "calendar.bestDay.label": "Best day",
  "calendar.bestDay.empty": "No paid day yet",
  "calendar.bestWeek.label": "Best week",
  "calendar.bestWeek.empty": "No 7-day stretch yet",
  "calendar.bestWeek.hint": "Best 7 days in a row",
  "calendar.bestWeek.range": "{start} to {end}",
  "calendar.projected.label": "Projected income",
  "calendar.projected.hint": "If you hit your daily targets",
  "calendar.projected.hintPast": "What this month could have paid",
  "calendar.earned.label": "Income earned so far",
  "calendar.earned.hint": "Earned this month so far",
  "calendar.earned.hintPast": "Earned in {month}",

  // ═══ ORGANIZATION CHARGING (EditorOrgChargeCard) ═════════════════════════
  // Ripple does not pay these figures. They never enter EditorEarning.
  "orgCharge.title": "Organization charging",
  "orgCharge.blurb":
    "Ripple does not pay you credits for organization work. Set a default rate, then change any video that cost more or less effort. Totals use each video's own rate.",
  "orgCharge.creditsPerVideo": "Default credits",
  "orgCharge.usdPerVideo": "Default USD",
  "orgCharge.save": "Save rates",
  "orgCharge.saving": "Saving",
  "orgCharge.saved":
    "Saved. These rates are for you to calculate what the organization owes. Ripple does not pay this.",
  "orgCharge.error.saveFailed": "Could not save those rates",
  "orgCharge.error.network": "network problem, nothing was saved.",
  "orgCharge.creator": "Creator",
  "orgCharge.videos": "Videos edited",
  "orgCharge.creditsDue": "Credits",
  "orgCharge.usdDue": "USD",
  "orgCharge.emptyCreators": "No finished videos yet for this organization.",
  "orgCharge.totals": "Total",
  "orgCharge.rateHint":
    "1 credit = $1.00. The default applies to every finished video until you set a different rate on that video.",
  "orgCharge.defaultTitle": "Default per video",
  "orgCharge.perVideoTitle": "Per video",
  "orgCharge.perVideoHint":
    "A lower-effort video can cost less than the default. Leave a row on the default unless you want a different rate.",
  "orgCharge.useDefault": "Use default",
  "orgCharge.saveVideo": "Save",
  "orgCharge.videoSaved":
    "Saved that video's rate. Ripple does not pay this.",
  "orgCharge.usesDefault": "Default",
  "orgCharge.customRate": "Custom",

} satisfies Namespace;
