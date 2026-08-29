/**
 * TAGALOG / FILIPINO — the `jobs` namespace. A PARTIAL of
 * lib/i18n/en/jobs.ts: same keys, same tokens, Filipino values.
 *
 * REGISTER: Taglish. "job", "clip", "ref", "round", "claim", "deliver",
 * "pause", "resume" stay English; the sentences around them are Filipino.
 *
 * ⚠️ `{step}` and `{steps}` arrive already formed from lib/editing/jobs-list.ts
 * and stay English by design, same as in the source file.
 *
 * ⛔ NEVER TRANSLATED: Ripple, Discord, Drive, Instagram, TikTok, YouTube.
 */
import type { Namespace } from "../catalogue";

export const jobs = {
  // ── The jobs list ─────────────────────────────────────────────────────────
  "list.stepper.aria": "{step}. Mga hakbang: {steps}.",
  "list.row.noCampaign": "Walang campaign",
  "list.row.unknownClient": "Hindi kilalang kliyente",
  "list.row.assets.oneClipOneRef": "{clips} clip · {refs} ref",
  "list.row.assets.oneClipManyRefs": "{clips} clip · {refs} na ref",
  "list.row.assets.manyClipsOneRef": "{clips} na clip · {refs} ref",
  "list.row.assets.manyClipsManyRefs": "{clips} na clip · {refs} na ref",
  "list.row.open.aria": "Buksan ang {headline}",
  "list.row.showDetails.aria": "Ipakita ang detalye ng {headline}",
  "list.error.title": "Hindi namin na-load ang mga editing job mo.",
  "list.error.retry": "Subukan ulit",
  "list.loading": "Nilo-load ang mga job mo",
  "list.filters.aria": "I-filter ang mga editing job",
  "list.sort.label": "Ayusin",
  "list.summary.none": "Walang naghihintay sa iyo ngayon.",
  "list.summary.singleJob": "{yours} sa {total} job ang naghihintay sa iyo.",
  "list.summary.oneOfMany": "{yours} sa {total} na job ang naghihintay sa iyo.",
  "list.summary.manyOfMany":
    "{yours} sa {total} na job ang naghihintay sa iyo.",
  "list.filterEmpty": "Walang laman sa ilalim ng {filter}.",

  // ── The countdown ─────────────────────────────────────────────────────────
  "countdown.claim.unknown": "Hindi alam ang claim window",
  "countdown.deliver.inProgress": "Ginagawa",
  "countdown.claim.closed":
    "Sarado na ang claim window: malapit na itong mag-expire",
  "countdown.deliver.pastDue": "Lampas na sa takdang oras: babalik ito sa pool",
  "countdown.claim.left": "{duration} pa para mag-claim",
  "countdown.deliver.left": "{duration} para mag-deliver",

  // ── The source files ──────────────────────────────────────────────────────
  "assets.kind.video": "Clip",
  "assets.kind.image": "Litrato",
  "assets.kind.audio": "Tunog",
  "assets.kind.other": "File",
  "assets.loading": "NILO-LOAD",
  "assets.empty":
    "Walang dagdag na file dito. Video lang ang ipinadala ng creator.",
  "assets.meta": "{kind} · {size}",
  "assets.download": "I-download",
  "assets.download.aria": "I-download ang {filename}",
  "assets.linkUnavailable": "Hindi available ang link",
  "assets.total.one": "{count} file · {size}",
  "assets.total.many": "{count} na file · {size}",

  // ── The delivered files ───────────────────────────────────────────────────
  "delivery.heading": "Mga file na na-deliver mo",
  "delivery.empty":
    "Wala pang naipadala pabalik. Idagdag ang edit at lahat ng kasama nito.",
  "delivery.round": "Round {round} · {size}",
  "delivery.round.unfinished": "Round {round} · {size} · hindi natapos",
  "delivery.remove.aria": "Alisin ang {filename}",
  "delivery.working": "GINAGAWA",
  "delivery.busy.attaching": "Ikinakabit",
  "delivery.busy.removing": "Inaalis",
  "delivery.add": "Magdagdag ng delivery files",
  "delivery.error.attach": "Hindi naikabit ang mga file na iyon.",
  "delivery.error.remove": "Hindi naalis ang file na iyon.",

  // ── The jobs view ─────────────────────────────────────────────────────────
  "view.discord.note":
    "Ang mga payment request at lahat ng iba pa ay dumadaan sa Discord.",
  "view.discord.cta": "Tapusin ang setup mo",
  "view.action.start": "Simulan ang edit",
  "view.action.pause": "I-pause",
  "view.action.resume": "Ituloy",
  "view.action.finish": "Tapusin",
  "view.action.working": "Ginagawa",
  "view.action.error.notYours": "Hindi nakatalaga sa iyo ang job na ito.",
  "view.action.error.failed": "Hindi ito natuloy. Subukan ulit.",
  "view.action.error.network": "May problema sa network. Subukan ulit.",
  "view.load.error.status": "Sumagot ang server ng {status}.",
  "view.load.error.unknown": "May nagkamali.",
  "view.title": "Mga job",
  "view.capacity": "{active} sa {max} aktibong job",
  "view.assigned.heading": "Mga nakatalagang job",
  "view.empty.title": "Wala pang job",
  "view.empty.body": "Dito lalabas ang trabahong nakatalaga sa iyo.",

  // ── The open-jobs alert card ──────────────────────────────────────────────
  "alert.headline.none": "Walang bukas na job ngayon",
  "alert.headline.one": "{count} bukas na job sa marketplace",
  "alert.headline.many": "{count} na bukas na job sa marketplace",
  "alert.detail.noneEmail":
    "Walang naghihintay na ma-claim. Ie-email ka namin kapag may bagong job.",
  "alert.detail.none": "Walang naghihintay na ma-claim.",
  "alert.detail.atCapacity":
    "May hawak kang {active} sa {max} aktibong job, kaya hindi ka pwedeng mag-claim ng iba hangga't wala kang na-deliver.",
  "alert.detail.race": "Ang unang editor na mag-claim ng job ang may-ari nito.",
  "alert.cta": "Buksan ang marketplace",
  "alert.email.toggle": "I-email ako kapag may bagong job na na-post",
  // ── The filter chips and the sort ─────────────────────────────────────────
  "list.filter.all": "Lahat",
  "list.filter.active": "Aktibo",
  "list.filter.review": "Handa nang i-review",
  "list.filter.done": "Tapos",
  "list.sort.needsYou": "Kailangan ka muna",
  "list.sort.newest": "Pinakabago",
  "list.sort.oldest": "Pinakaluma",

  // ── The four step names and the stepper line ──────────────────────────────
  "list.stepName.sent": "Naipadala",
  "list.stepName.editing": "Ini-edit",
  "list.stepName.delivered": "Na-deliver",
  "list.stepName.accepted": "Tinanggap",
  "list.step.at": "Hakbang {done} sa {total}: {name}",
  "list.step.notStarted":
    "Hindi pa nagsisimula. Ang hakbang 1 sa {total} ay {name}",
  "list.pausedBadge": "Naka-pause ang orasan",

  // ── The row badge, in the EDITOR's voice ──────────────────────────────────
  "list.badge.readyToSend": "Hindi pa naipapadala",
  "list.badge.awaitingEditor": "Nakatalaga sa iyo",
  "list.badge.editorWorking": "Ikaw ang nag-eedit",
  "list.badge.revising": "Balik para sa pagbabago",
  "list.badge.delivered": "Na-deliver",
  "list.badge.inUse": "Aprubado",
  "list.badge.editorFinished": "Tapos na",

  // ── The live state line ───────────────────────────────────────────────────
  "list.live.notSent": "Hindi pa naipapadala",
  "list.live.startOverdue": "Lampas na sa simula nang {duration}",
  "list.live.deliveryOverdue": "Lampas na sa delivery nang {duration}",
  "list.live.waitingOnYou": "Naghihintay sa iyo",
  "list.live.waitingOnYou.for": "Naghihintay sa iyo nang {duration}",
  "list.live.editing": "Ini-edit",
  "list.live.editing.for": "Ini-edit nang {duration}",
  "list.live.editing.paused": "Ini-edit (naka-pause)",
  "list.live.editing.for.paused": "Ini-edit nang {duration} (naka-pause)",
  "list.live.revising": "Balik sa iyo para sa mga pagbabago",
  "list.live.revising.for":
    "Balik sa iyo para sa mga pagbabago nang {duration}",
  "list.live.revising.paused":
    "Balik sa iyo para sa mga pagbabago (naka-pause)",
  "list.live.revising.for.paused":
    "Balik sa iyo para sa mga pagbabago nang {duration} (naka-pause)",
  "list.live.withCreator": "Nasa creator",
  "list.live.withCreator.for": "Nasa creator nang {duration}",
} satisfies Namespace;
