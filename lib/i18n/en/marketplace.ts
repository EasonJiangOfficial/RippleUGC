/**
 * ENGLISH — the `marketplace` namespace: the open job board an editor claims
 * work from, and the slide-out behind each card.
 *
 * OWNED BY GROUP 1 of the editor-translation split. Files in this namespace:
 *   components/editor/EditorMarketplaceBoard.tsx
 *   components/editor/EditorMarketplaceView.tsx
 *   app/editor/marketplace/page.tsx                (no copy of its own)
 *
 * ⛔ NEVER TRANSLATE: Ripple, Discord, PayPal, Instagram, TikTok, YouTube,
 * Drive, CapCut, Premiere Pro, After Effects, DaVinci Resolve, Final Cut Pro,
 * any `data-testid` value, and any string a test asserts verbatim (see
 * components/editor/__tests__/editor-marketplace-*.component.test.tsx).
 *
 * ⚠️ MP4 and MOV in `deliver.formats` are CONTAINER FORMAT NAMES, not words.
 * They stay as they are in every locale; only the prose around them moves.
 *
 * ⚠️ THE `{pay}` TOKEN IN `issue.release.*` ARRIVES ALREADY FORMATTED, symbol
 * and all ("$4"). It is a money amount, so it is passed through opaque rather
 * than being assembled here out of a symbol and a number — currency symbols do
 * not sit on the same side of the figure in every locale.
 *
 * ⚠️ NO PLURAL ENGINE — see catalogue.ts. Every counted phrase here is a
 * `.one` / `.many` PAIR chosen by the call site.
 *
 * A flat Record<string, string>: dots are part of the KEY, not a nesting level.
 */
import type { Namespace } from "../catalogue";

export const marketplace = {
  sendCreditPrice: "Sending to editors costs {credits} credits. Planning itself is free.",
  sendCreditPriceOne: "Sending to editors costs {credits} credit. Planning itself is free.",
  "creatorRequest.back": "Back to editing",
  "creatorRequest.title": "Editor request",
  "creatorRequest.loading": "Loading your request…",
  "creatorRequest.retry": "Try again",
  "creatorRequest.notes": "Your original notes",
  "creatorRequest.reference": "Reference video",
  "creatorRequest.referenceMissing": "The original reference link is unavailable.",
  "creatorRequest.referenceOpen": "Open reference video",
  "creatorRequest.finished": "Finished edit",
  "creatorRequest.openFinished": "Open finished cut",
  "creatorRequest.deliveredVideos.one": "{count} finished video delivered",
  "creatorRequest.deliveredVideos.many": "{count} finished videos delivered",
  "creatorRequest.finishedVideo": "Finished video {count}",
  "creatorRequest.downloadVideo": "Download video {count}",
  "creatorRequest.previewDownload": "Preview / download",
  "creatorRequest.viewPlanner": "View in planner",
  "creatorRequest.addPlanner": "Add to planner",
  "creatorRequest.deal": "UGC Deal for your finished cut",
  "creatorRequest.chooseDeal": "Choose a UGC Deal",
  "creatorRequest.planner": "Open in planner",
  "creatorRequest.listError": "We couldn’t load your other editor requests.",
  "creatorRequest.listTitle": "More editor requests",
  "creatorRequest.listHelp": "Open a request to see your original notes and finished edit.",
  "creatorRequest.listLimit": "Showing your 100 latest requests here. Links to older requests still open their details.",
  "creatorRequest.loadError": "Couldn't load this editor request.",
  "creatorRequest.actionError": "That action couldn't be completed.",
  "creatorRequest.deliveryError": "Couldn't open the finished cut.",
  "creatorRequest.AVAILABLE": "Waiting for an editor",
  "creatorRequest.CLAIMED": "Editor working",
  "creatorRequest.DELIVERED": "Delivered",
  "creatorRequest.TIMED_OUT_UNCLAIMED": "Refunded: nobody claimed it",
  "creatorRequest.TIMED_OUT_UNDELIVERED": "Refunded: editor didn't deliver",
  "creatorRequest.WITHDRAWN": "Withdrawn",
  "creatorRequest.CANCELLED": "Cancelled",

  "translation.label": "Translated",
  "translation.viewOriginal": "View original",
  "translation.viewTranslation": "View translation",
  "translation.unavailable": "Showing original. Translation is unavailable.",
  "translation.retry": "Retry translation",

  // ── The board shell ──────────────────────────────────────────────────────
  "board.title": "Editing marketplace",
  "board.loading": "Loading the marketplace",
  "board.description":
    "Every request here is open to all editors in your scope. The first editor to claim a job owns it. Then upload the finished cut here to deliver it.",
  "board.openJobs.title": "Open jobs",
  "board.openJobs.emptyTitle": "No open jobs right now",
  "board.openJobs.emptyText":
    "New requests appear here the moment a creator sends one, and the first editor to claim one owns it.",
  "board.lapsed.title": "Lapsed in the last 7 days",
  "board.lapsed.subtitle":
    "Jobs the pool did not complete. Two different things happen here, and they are not the same problem.",

  // ── Q15 scope: where this editor may work, and who changes that ──────────
  "scope.none": "No marketplace access",
  "scope.global": "Editing for all of Ripple",
  "scope.brand": "Editing for your brand",
  "scope.inactive.title": "You are not in the editing marketplace yet",
  "scope.inactive.body":
    "Marketplace access is granted by a Ripple admin, not requested from here. Your existing per-creator editing work is unaffected. Only the shared request pool is gated.",

  // ── The 6-job cap, always on screen ──────────────────────────────────────
  "capacity.count": "Active jobs: {active} / {max} limit",
  "capacity.atLimit":
    "You've reached your {max}-job limit. Deliver one to free a slot: open jobs stay in the pool, but another editor can claim them first.",
  "capacity.headroom.one":
    "You can claim {remaining} more job. Delivered jobs don't count: once you hand a cut back, the slot is free.",
  "capacity.headroom.many":
    "You can claim {remaining} more jobs. Delivered jobs don't count: once you hand a cut back, the slot is free.",

  // ── The job heading and its creator byline ───────────────────────────────
  "request.untitled": "Untitled edit request",
  "request.anonymousCreator": "A Ripple creator",
  "request.ingredients.one": "{count} ingredient",
  "request.ingredients.many": "{count} ingredients",
  "request.ingredients.none": "no ingredients attached",
  "request.finishedVideos.one": "{count} finished video",
  "request.finishedVideos.many": "{count} finished videos",
  "request.ripplePayEstimate": "For Ripple-paid work: {credits} credits",
  "request.payEarned": "{credits} credits earned",

  // ── The reference video ──────────────────────────────────────────────────
  "reference.title": "Reference video",
  "reference.titleForPlatform": "{platform} reference video",
  "reference.openAria": "Open {title}",

  // ── The creator's post time ──────────────────────────────────────────────
  "schedule.none": "No post time yet",
  "schedule.posts": "Posts",
  "schedule.passed": "passed, post held",
  "schedule.beatThis": "beat this, not the deadline",
  "schedule.in": "in {duration}",

  // ── The pool card ────────────────────────────────────────────────────────
  "pool.reoffered": "Back in the pool: a previous editor didn't deliver",
  "job.openCta": "Watch & read the brief",

  // ── Claiming, and its three outcomes ─────────────────────────────────────
  "claim.cta": "Claim this job",
  "claim.busy": "Claiming…",
  "claim.atLimitTitle": "You've reached your {max}-job limit.",
  "claim.holding":
    "Current active work: {active}; limit: {max}. Deliver one to claim this.",
  "claim.refusedCap":
    "You've reached your {max}-job limit. This one is still in the pool for whenever you have a free slot.",
  "claim.lost": "Another editor claimed this one first.",
  "claim.failed": "Could not claim this job.",

  // ── /editor/queue's marketplace section ──────────────────────────────────
  "claimed.heading": "Marketplace jobs",
  "claimed.loading": "Loading your marketplace jobs",
  // ⚠️ THIS SENTENCE PROMISED THE OPPOSITE OF BOTH HALVES OF THE REAL RULE —
  // editing-assignment-17. It read "Miss a deadline and the job goes back to
  // the pool, refunded." Measured: missing the delivery deadline does NOTHING
  // by itself — the CREATOR then chooses re-pool or refund
  // (`repoolLateEditRequest` / `refundLateEditRequest`, lib/editor/requests.ts)
  // — a re-pool keeps their credits SPENT, and if they choose nothing the 48h
  // backstop CANCELS and refunds and never re-pools
  // (`sweepAbandonedClaims`, whose `returnedToPool` is a hard 0). So the old
  // copy told an editor the job would come back to the pool (it does not,
  // automatically) and that the creator would be refunded (not if they
  // re-pool). Editor-facing copy has to match the money rule.
  "claimed.deadlineNote":
    "Miss a deadline and the creator decides: reopen the job for another editor, or cancel it and take their credits back. Either way you lose the pay on it.",
  "claimed.empty": "You have not claimed any marketplace jobs.",
  "claimed.emptyLink": "Browse the open pool",
  "claimed.handBack": "Hand back",
  "claimed.deliverCta": "Deliver the cut",

  // ── The brief, in the slide-out ──────────────────────────────────────────
  "slideout.untitled": "Edit request",
  "slideout.caption": "Caption",
  "brief.heading": "What the creator asked for",
  "brief.round": "Round {count}",
  "brief.revisionNote": "What to change this time",

  // ── The creator's material ───────────────────────────────────────────────
  "assets.none": "No material attached",
  "assets.heading.one": "The creator's material · {count} file",
  "assets.heading.many": "The creator's material · {count} files",
  "assets.loading": "Loading",
  "assets.download": "Download",
  "assets.downloadAll": "Download all {count}",
  "assets.outputTitle": "Finished video {count}",
  "assets.sharedMaterial": "Shared material",
  "assets.unavailable": "Unavailable",
  "assets.forbidden": "Those files aren't available to you.",
  "assets.loadFailed": "Couldn't load the file list. Try again.",

  // ── Delivering the finished cut ──────────────────────────────────────────
  "deliver.heading": "Deliver the finished cut",
  "deliver.multiIntro": "Upload {count} finished videos for this job. Raw clips are ingredients, not finished videos.",
  "deliver.multiSlot": "Finished video {count}",
  "deliver.keepPrevious": "Keep previous cut",
  "deliver.multiNotePlaceholder": "Note to creator (optional)",
  "deliver.multiUploading": "Uploading finished videos · {progress}%",
  "deliver.cancelUpload": "Cancel upload",
  "deliver.multiCta": "Deliver {count} finished videos",
  "deliver.dropzone": "Drop the finished cut here, or choose a file",
  "deliver.formats": "MP4, MOV or any video file",
  "deliver.notePlaceholder":
    "Optional note for the creator (versions, hook choices…)",
  "deliver.progressAria": "Delivery upload progress",
  "deliver.cancelAria": "Cancel the upload",
  "deliver.cta": "Deliver",
  "deliver.done": "Delivered. The creator has been notified.",
  "deliver.failed": "Could not deliver this job.",
  // The attachment row: one file, four phases (empty, attached, uploading,
  // failed). `deliver.sentOf` takes two ALREADY FORMATTED byte sizes, for the
  // same reason `{pay}` arrives formatted: unit and figure order are not the
  // same in every locale, so they are never assembled here.
  "deliver.chosenFile": "The chosen cut",
  "deliver.ready": "Ready to deliver",
  "deliver.sentOf": "{sent} of {total}",
  "deliver.finishing": "Finishing delivery",
  "deliver.uploadFailedKept": "Upload failed. The file is still attached.",
  "deliver.replace": "Replace",
  "deliver.removeAria": "Remove the attached file",
  "deliver.uploadingAria": "Uploading the cut",
  "deliver.busy": "Delivering…",
  "deliver.finishingBusy": "Finishing…",
  "deliver.retry": "Try again",

  // ── The terminal, delivered section ──────────────────────────────────────
  "delivered.heading": "Delivered by you",
  "delivered.lede":
    "Finished cuts you handed back. Delivered jobs don't count toward your active-job limit: once you hand a cut back, the slot is free. Open one to see how it performed once the creator posts it.",
  "delivered.badge": "Delivered",
  "delivered.on": "Delivered {date}",
  "delivered.yourNote": "Your note:",
  "delivered.seePerformance": "See performance",

  // ── Q17: how the delivered cut did ───────────────────────────────────────
  "performance.heading": "Performance",
  "performance.checking": "Checking whether this has been posted…",
  "performance.failed": "Couldn't load performance for this job.",
  "performance.notPosted":
    "Delivered. The creator has not posted this yet. Performance shows up here once they publish it.",
  "performance.noPost":
    "This delivery was never scheduled to post, so there is nothing to report yet.",

  // ── Q14: the two timeout outcomes, kept apart ────────────────────────────
  "lapse.claimTimeout.label": "Expired: nobody claimed it",
  "lapse.claimTimeout.note":
    "This sat in the pool until its claim window ran out. No editor took it, and the creator was refunded.",
  "lapse.deliveryTimeout.label": "Dropped: claimed, never delivered",
  "lapse.deliveryTimeout.note.mine":
    "You claimed this and the delivery window ran out before it came back. It was cancelled and the creator was refunded.",
  "lapse.deliveryTimeout.note.other":
    "An editor claimed this and the delivery window ran out. It was cancelled and the creator was refunded.",
  "lapse.fallback.label": "Cancelled",
  "lapse.fallback.note": "This request was cancelled.",
  "lapse.yourClaim": "This was your claim.",

  // ── Handing a job back, and flagging one ─────────────────────────────────
  "issue.untitled": "Untitled request",
  "issue.why": "Why?",
  "issue.note.required": "Tell us what happened (required)",
  "issue.note.optional": "Anything to add? (optional)",
  "issue.cancel": "Cancel",
  "issue.release.title": "Hand this job back?",
  "issue.release.lede":
    "It goes back to the open pool for another editor, and frees one of your active slots. You forfeit {pay} of pay on this job.",
  "issue.release.confirm": "Hand it back",
  "issue.release.failure": "Couldn't hand that job back.",
  "issue.release.toast": "Job handed back. You forfeited {pay} of pay.",
  "issue.release.toastWithSlots":
    "Job handed back. You forfeited {pay} of pay. You're now on {active} of {max} jobs.",
  "issue.escalate.title": "Flag this request",
  "issue.escalate.lede":
    "Nothing changes about the job: this raises it with the Ripple team to look at. Keep working on it, or hand it back separately.",
  "issue.escalate.confirm": "Flag it for review",
  "issue.escalate.failure": "Couldn't flag that request.",
  "issue.escalate.toast":
    "Flagged for review. We'll take a look and get back to you.",

  // ── The transport half (EditorMarketplaceView) ───────────────────────────
  "view.loadFailed": "Could not load the marketplace. Try again in a moment.",
  "view.networkError": "Network error. Please try again.",
  "view.presignFailed": "Could not prepare the upload.",
  "view.uploadFailed": "The upload did not complete. Try again.",
} satisfies Namespace;
