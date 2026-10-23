/**
 * TAGALOG / FILIPINO — the `marketplace` namespace. A PARTIAL of
 * lib/i18n/en/marketplace.ts: same keys, same tokens, Filipino values.
 *
 * REGISTER: Taglish. "job", "claim", "deliver", "pool", "slot", "brief",
 * "clip" and "marketplace" stay English because that is the vocabulary a
 * Filipino video editor already works in.
 *
 * ⚠️ MP4 and MOV are container format names, not words. `{pay}` arrives
 * already formatted with its currency symbol; only the prose moves.
 *
 * ⛔ NEVER TRANSLATED: Ripple, Discord, PayPal, Instagram, TikTok, YouTube.
 */
import type { Namespace } from "../catalogue";

export const marketplace = {
  sendCreditPrice: "Ang pagpapadala sa editors ay nagkakahalaga ng {credits} credits. Libre ang pagpaplano mismo.",
  sendCreditPriceOne: "Ang pagpapadala sa editors ay nagkakahalaga ng {credits} credits. Libre ang pagpaplano mismo.",
  "creatorRequest.back": "Bumalik sa pag-edit",
  "creatorRequest.title": "Request sa editor",
  "creatorRequest.loading": "Nilo-load ang request mo…",
  "creatorRequest.retry": "Subukan muli",
  "creatorRequest.notes": "Mga orihinal mong tala",
  "creatorRequest.reference": "Reference video",
  "creatorRequest.referenceMissing": "Hindi available ang orihinal na reference link.",
  "creatorRequest.referenceOpen": "Buksan ang reference video",
  "creatorRequest.finished": "Natapos na edit",
  "creatorRequest.openFinished": "Buksan ang natapos na edit",
  "creatorRequest.deliveredVideos.one": "Na-deliver ang {count} natapos na video",
  "creatorRequest.deliveredVideos.many": "Na-deliver ang {count} natapos na video",
  "creatorRequest.finishedVideo": "Natapos na video {count}",
  "creatorRequest.downloadVideo": "I-download ang video {count}",
  "creatorRequest.previewDownload": "I-preview / i-download",
  "creatorRequest.viewPlanner": "Tingnan sa planner",
  "creatorRequest.addPlanner": "Idagdag sa planner",
  "creatorRequest.deal": "UGC Deal para sa natapos mong edit",
  "creatorRequest.chooseDeal": "Pumili ng UGC Deal",
  "creatorRequest.planner": "Buksan sa planner",
  "creatorRequest.listError": "Hindi namin ma-load ang iba mong request sa editor.",
  "creatorRequest.listTitle": "Iba pang request sa editor",
  "creatorRequest.listHelp": "Magbukas ng request para makita ang orihinal mong tala at natapos na edit.",
  "creatorRequest.listLimit": "Ipinapakita rito ang 100 pinakabago mong request. Mabubuksan pa rin ang detalye ng mga lumang request gamit ang kanilang link.",
  "creatorRequest.loadError": "Hindi ma-load ang request na ito sa editor.",
  "creatorRequest.actionError": "Hindi makumpleto ang aksyon na iyon.",
  "creatorRequest.deliveryError": "Hindi mabuksan ang natapos na edit.",
  "creatorRequest.AVAILABLE": "Naghihintay ng editor",
  "creatorRequest.CLAIMED": "Gumagawa ang editor",
  "creatorRequest.DELIVERED": "Na-deliver",
  "creatorRequest.TIMED_OUT_UNCLAIMED": "Na-refund: walang kumuha",
  "creatorRequest.TIMED_OUT_UNDELIVERED": "Na-refund: hindi nag-deliver ang editor",
  "creatorRequest.WITHDRAWN": "Binawi",
  "creatorRequest.CANCELLED": "Kinansela",

  "translation.label": "Isinalin",
  "translation.viewOriginal": "Tingnan ang orihinal",
  "translation.viewTranslation": "Tingnan ang salin",
  "translation.unavailable": "Orihinal ang ipinapakita. Hindi available ang salin.",
  "translation.retry": "Subukang isalin muli",

  // ── The board shell ──────────────────────────────────────────────────────
  "board.title": "Pamilihan ng pag-edit",
  "board.description":
    "Bukas sa lahat ng editor sa scope mo ang bawat request dito. Ang unang editor na mag-claim ng job ang may-ari nito. Pagkatapos, i-upload dito ang tapos na edit para ma-deliver ito.",
  "board.openJobs.title": "Mga bukas na job",
  "board.openJobs.emptyTitle": "Walang bukas na job ngayon",
  "board.openJobs.emptyText":
    "Lalabas dito ang mga bagong request sa oras na may magpadala na creator, at ang unang editor na mag-claim ang may-ari nito.",
  "board.lapsed.title": "Lumipas sa nakaraang 7 araw",
  "board.lapsed.subtitle":
    "Mga job na hindi natapos ng pool. Dalawang magkaibang bagay ang nangyayari dito, at hindi sila iisang problema.",

  // ── Scope ────────────────────────────────────────────────────────────────
  "scope.none": "Walang access sa marketplace",
  "scope.global": "Nag-eedit para sa buong Ripple",
  "scope.brand": "Nag-eedit para sa brand mo",
  "scope.inactive.title": "Wala ka pa sa editing marketplace",
  "scope.inactive.body":
    "Ang access sa marketplace ay ibinibigay ng Ripple admin, hindi hinihingi mula dito. Hindi apektado ang kasalukuyang per-creator editing work mo. Ang shared request pool lang ang naka-gate.",

  // ── The job cap ──────────────────────────────────────────────────────────
  "capacity.count": "{active} sa {max} aktibong job",
  "capacity.atLimit":
    "Nasa limit ka nang {max} aktibong job. Mag-deliver ng isa para may bakanteng slot: nananatili sa pool ang mga bukas na job, pero pwede kang maunahan ng ibang editor.",
  "capacity.headroom.one":
    "Pwede ka pang mag-claim ng {remaining} job. Hindi binibilang ang mga na-deliver na: sa oras na maisauli mo ang edit, bakante na ang slot.",
  "capacity.headroom.many":
    "Pwede ka pang mag-claim ng {remaining} pang job. Hindi binibilang ang mga na-deliver na: sa oras na maisauli mo ang edit, bakante na ang slot.",

  // ── The job heading ──────────────────────────────────────────────────────
  "request.untitled": "Edit request na walang pamagat",
  "request.anonymousCreator": "Isang Ripple creator",
  "request.ingredients.one": "{count} sangkap",
  "request.ingredients.many": "{count} na ingredient",
  "request.ingredients.none": "walang nakalakip na ingredient",
  "request.finishedVideos.one": "{count} natapos na video",
  "request.finishedVideos.many": "{count} natapos na video",
  "request.ripplePayEstimate": "Para sa trabahong binabayaran ng Ripple: {credits} credit",
  "request.payEarned": "{credits} credit na kinita",

  // ── The reference video ──────────────────────────────────────────────────
  "reference.title": "Video na sanggunian",
  "reference.titleForPlatform": "Video na sanggunian sa {platform}",
  "reference.openAria": "Buksan ang {title}",

  // ── The creator's post time ──────────────────────────────────────────────
  "schedule.none": "Wala pang oras ng post",
  "schedule.posts": "Magpo-post",
  "schedule.passed": "lumipas na, naka-hold ang post",
  "schedule.beatThis": "unahan ito, hindi ang deadline",
  "schedule.in": "sa loob ng {duration}",

  // ── The pool card ────────────────────────────────────────────────────────
  "pool.reoffered": "Balik sa pool: hindi nag-deliver ang naunang editor",
  "job.openCta": "Panoorin at basahin ang brief",

  // ── Claiming ─────────────────────────────────────────────────────────────
  "claim.cta": "I-claim ang job na ito",
  "claim.busy": "Kinukuha…",
  "claim.atLimitTitle": "Nasa limit ka nang {max} aktibong job.",
  "claim.holding":
    "May hawak kang {active} sa {max} aktibong job. Mag-deliver ng isa para makuha ito.",
  "claim.refusedCap":
    "Nasa limit ka nang {max} aktibong job. Nasa pool pa rin ito para sa oras na may bakante ka.",
  "claim.lost": "May ibang editor na nakauna dito.",
  "claim.failed": "Hindi na-claim ang job na ito.",

  // ── The queue's marketplace section ──────────────────────────────────────
  "claimed.heading": "Mga marketplace job",
  "claimed.deadlineNote":
    "Kapag lumampas ka sa deadline, ang creator ang magpapasya: buksan muli ang job para sa ibang editor, o kanselahin ito at bawiin ang mga credit. Hindi ka mababayaran para sa job na iyon sa alinmang piliin niya.",
  "claimed.empty": "Wala ka pang na-claim na marketplace job.",
  "claimed.emptyLink": "Tingnan ang bukas na pool",
  "claimed.handBack": "Isauli",
  "claimed.deliverCta": "I-deliver ang edit",

  // ── The brief ────────────────────────────────────────────────────────────
  "slideout.untitled": "Hiling na pag-edit",
  "slideout.caption": "Kapsyon",
  "brief.heading": "Ang hiniling ng creator",
  "brief.round": "Ikot {count}",
  "brief.revisionNote": "Ano ang babaguhin sa pagkakataong ito",

  // ── The creator's material ───────────────────────────────────────────────
  "assets.none": "Walang nakalakip na materyal",
  "assets.heading.one": "Materyal ng creator · {count} file",
  "assets.heading.many": "Materyal ng creator · {count} na file",
  "assets.loading": "Nilo-load",
  "assets.download": "I-download",
  "assets.downloadAll": "I-download lahat ng {count}",
  "assets.outputTitle": "Natapos na video {count}",
  "assets.sharedMaterial": "Pinagsasaluhang materyal",
  "assets.unavailable": "Hindi available",
  "assets.forbidden": "Hindi available sa iyo ang mga file na iyon.",
  "assets.loadFailed": "Hindi na-load ang listahan ng file. Subukan ulit.",

  // ── Delivering the finished cut ──────────────────────────────────────────
  "deliver.heading": "I-deliver ang tapos na edit",
  "deliver.multiIntro": "I-upload ang {count} natapos na video para sa trabahong ito. Sangkap ang mga raw clip, hindi mga natapos na video.",
  "deliver.multiSlot": "Natapos na video {count}",
  "deliver.keepPrevious": "Panatilihin ang naunang edit",
  "deliver.multiNotePlaceholder": "Tala para sa creator (opsyonal)",
  "deliver.multiUploading": "Ina-upload ang mga natapos na video · {progress}%",
  "deliver.cancelUpload": "Kanselahin ang upload",
  "deliver.multiCta": "I-deliver ang {count} natapos na video",
  "deliver.dropzone": "I-drop dito ang tapos na edit, o pumili ng file",
  "deliver.formats": "MP4, MOV o kahit anong video file",
  "deliver.notePlaceholder":
    "Opsyonal na tala para sa creator (mga bersyon, piniling hook…)",
  "deliver.progressAria": "Progreso ng delivery upload",
  "deliver.cancelAria": "Kanselahin ang upload",
  "deliver.cta": "I-deliver",
  "deliver.done": "Na-deliver na. Naabisuhan na ang creator.",
  "deliver.failed": "Hindi na-deliver ang job na ito.",

  // ── The delivered section ────────────────────────────────────────────────
  "delivered.heading": "Na-deliver mo",
  "delivered.lede":
    "Mga tapos na edit na naisauli mo. Hindi binibilang ang mga na-deliver sa limit ng aktibong job: sa oras na maisauli mo ang edit, bakante na ang slot. Buksan ang isa para makita kung paano ito nag-perform kapag na-post na ito ng creator.",
  "delivered.badge": "Na-deliver",
  "delivered.on": "Na-deliver noong {date}",
  "delivered.yourNote": "Tala mo:",
  "delivered.seePerformance": "Tingnan ang performance",

  // ── How the delivered cut did ────────────────────────────────────────────
  "performance.heading": "Pagganap",
  "performance.checking": "Tinitingnan kung na-post na ito…",
  "performance.failed": "Hindi na-load ang performance ng job na ito.",
  "performance.notPosted":
    "Na-deliver na. Hindi pa ito na-post ng creator. Lalabas dito ang performance kapag na-publish na nila ito.",
  "performance.noPost":
    "Ang delivery na ito ay hindi kailanman na-iskedyul na i-post, kaya wala pang maiuulat.",

  // ── The two timeout outcomes ─────────────────────────────────────────────
  "lapse.claimTimeout.label": "Expired: walang nag-claim",
  "lapse.claimTimeout.note":
    "Nanatili ito sa pool hanggang maubos ang claim window nito. Walang editor ang kumuha, at nirefund ang creator.",
  "lapse.deliveryTimeout.label": "Na-drop: na-claim, hindi na-deliver",
  "lapse.deliveryTimeout.note.mine":
    "Na-claim mo ito at naubos ang delivery window bago ito naibalik. Kinansela ito at nirefund ang creator.",
  "lapse.deliveryTimeout.note.other":
    "May editor na nag-claim nito at naubos ang delivery window. Kinansela ito at nirefund ang creator.",
  "lapse.fallback.label": "Kinansela",
  "lapse.fallback.note": "Kinansela ang request na ito.",
  "lapse.yourClaim": "Ito ang claim mo.",

  // ── Handing a job back, and flagging one ─────────────────────────────────
  "issue.untitled": "Request na walang pamagat",
  "issue.why": "Bakit?",
  "issue.note.required": "Sabihin mo kung ano ang nangyari (kailangan)",
  "issue.note.optional": "May idadagdag ka pa? (opsyonal)",
  "issue.cancel": "Kanselahin",
  "issue.release.title": "Isasauli ang job na ito?",
  "issue.release.lede":
    "Babalik ito sa bukas na pool para sa ibang editor, at mababakante ang isa sa mga slot mo. Mawawala sa iyo ang {pay} na bayad sa job na ito.",
  "issue.release.confirm": "Isauli ito",
  "issue.release.failure": "Hindi naisauli ang job na iyon.",
  "issue.release.toast": "Naisauli ang job. Nawala sa iyo ang {pay} na bayad.",
  "issue.release.toastWithSlots":
    "Naisauli ang job. Nawala sa iyo ang {pay} na bayad. Nasa {active} sa {max} job ka na ngayon.",
  "issue.escalate.title": "I-flag ang request na ito",
  "issue.escalate.lede":
    "Walang magbabago sa job: ipinaparating lang nito sa Ripple team na tingnan ito. Ituloy mo lang ang trabaho, o isauli ito nang hiwalay.",
  "issue.escalate.confirm": "I-flag para sa review",
  "issue.escalate.failure": "Hindi na-flag ang request na iyon.",
  "issue.escalate.toast":
    "Na-flag para sa review. Titingnan namin ito at babalikan ka.",

  // ── The transport half ───────────────────────────────────────────────────
  "view.loadFailed": "Hindi na-load ang marketplace. Subukan ulit maya-maya.",
  "view.networkError": "May problema sa network. Pakisubukan ulit.",
  "view.presignFailed": "Hindi naihanda ang upload.",
  "view.uploadFailed": "Hindi natapos ang upload. Subukan ulit.",
  // ── The upload panel, mid-flight ─────────────────────────────────────────
  "board.loading": "Nilo-load ang marketplace",
  "claimed.loading": "Nilo-load ang mga marketplace job mo",
  "deliver.chosenFile": "Ang piniling edit",
  "deliver.ready": "Handa nang i-deliver",
  "deliver.sentOf": "{sent} sa {total}",
  "deliver.finishing": "Tinatapos ang delivery",
  "deliver.uploadFailedKept":
    "Hindi natapos ang upload. Nakalakip pa rin ang file.",
  "deliver.replace": "Palitan",
  "deliver.removeAria": "Alisin ang nakalakip na file",
  "deliver.uploadingAria": "Ina-upload ang edit",
  "deliver.busy": "Idini-deliver…",
  "deliver.finishingBusy": "Tinatapos…",
  "deliver.retry": "Subukan ulit",
} satisfies Namespace;
