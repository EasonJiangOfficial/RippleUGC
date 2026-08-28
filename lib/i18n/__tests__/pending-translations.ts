/**
 * ⚠️ THE OUTSTANDING TRANSLATION WORK, ENUMERATED. Currently 66 keys.
 *
 * These are ENGLISH keys that hi, tl, ur and id have no value for yet.
 * Every one of them RENDERS CORRECTLY today: `translate()` falls back to the
 * English string, which always exists. So this is not a bug list, it is a
 * WORK list, and it is checked in so the work is visible in source instead of
 * living in a report somebody read once.
 *
 * ═══ A SNAPSHOT, AND `translation-gap.test.ts` PINS IT ═════════════════
 * That suite asserts the REAL gap equals this list EXACTLY, in both
 * directions, so the list can neither miss a newly extracted key nor keep a
 * key somebody has since translated. See its docblock for the argument.
 *
 * ═══ HOW TO SHRINK IT ═════════════════════════════════════════
 * Translate a key into all four locales, then DELETE it from here. When a
 * namespace empties, leave the `[]`: the empty array is the statement "this
 * namespace is fully translated", and the parity test in each locale's own
 * suite reads it.
 *
 * ⛔ DO NOT add a key here to silence a red test. A key belongs here only
 * because four translations are genuinely outstanding. Adding one to dodge a
 * failure converts a translation gap into a permanent English string.
 */
import type { NamespaceName } from "../en";

export const PENDING_TRANSLATION: Record<NamespaceName, readonly string[]> = {
  marketplace: [
    "board.loading",
    "claimed.loading",
    "deliver.busy",
    "deliver.chosenFile",
    "deliver.finishing",
    "deliver.finishingBusy",
    "deliver.ready",
    "deliver.removeAria",
    "deliver.replace",
    "deliver.retry",
    "deliver.sentOf",
    "deliver.uploadFailedKept",
    "deliver.uploadingAria",
  ],
  jobs: [
    "list.badge.awaitingEditor",
    "list.badge.delivered",
    "list.badge.editorFinished",
    "list.badge.editorWorking",
    "list.badge.inUse",
    "list.badge.readyToSend",
    "list.badge.revising",
    "list.filter.active",
    "list.filter.all",
    "list.filter.done",
    "list.filter.review",
    "list.live.deliveryOverdue",
    "list.live.editing",
    "list.live.editing.for",
    "list.live.editing.for.paused",
    "list.live.editing.paused",
    "list.live.notSent",
    "list.live.revising",
    "list.live.revising.for",
    "list.live.revising.for.paused",
    "list.live.revising.paused",
    "list.live.startOverdue",
    "list.live.waitingOnYou",
    "list.live.waitingOnYou.for",
    "list.live.withCreator",
    "list.live.withCreator.for",
    "list.pausedBadge",
    "list.sort.needsYou",
    "list.sort.newest",
    "list.sort.oldest",
    "list.step.at",
    "list.step.notStarted",
    "list.stepName.accepted",
    "list.stepName.delivered",
    "list.stepName.editing",
    "list.stepName.sent",
  ],
  /** Fully translated in all four locales. */
  earnings: [],
  workspace: [
    "inbox.bell",
    "inbox.empty",
    "inbox.loading",
    "inbox.markAllRead",
    "inbox.osTitle.many",
    "inbox.osTitle.one",
    "inbox.title",
    "overlay.close",
    "settings.language.error.save",
    "settings.language.help",
    "settings.language.notReady",
    "settings.language.rowLabel",
    "settings.language.title",
    "settings.notifications.email.help",
    "settings.notifications.email.label",
    "settings.notifications.error.load",
    "settings.notifications.title",
  ],
};
