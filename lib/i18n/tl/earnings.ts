/**
 * TAGALOG / FILIPINO — the `earnings` namespace. A PARTIAL of
 * lib/i18n/en/earnings.ts: same keys, same tokens, Filipino values.
 *
 * REGISTER: Taglish. "withdraw", "credits", "payout", "tax form" and
 * "assignment" stay English; the sentences around them are Filipino.
 *
 * ⛔ NEVER TRANSLATED: Ripple, Wise / PayPal, Stripe, Discord, the IRS, W-9,
 * W-8BEN, W-8BEN-E, currency codes and money amounts.
 *
 * ⚠️ The `Error: ` prefix is CODE, not copy, and lives at the call site. Only
 * the sentence after it is here.
 */
import type { Namespace } from "../catalogue";

export const earnings = {
  // ═══ THE BALANCE AND THE ASK ═════════════════════════════════════════════
  "withdraw.loading": "Nilo-load ang kita mo",
  "withdraw.loadFailed":
    "Hindi na-load ang kita mo. I-refresh para subukan ulit.",
  "withdraw.available.title": "Pwedeng i-withdraw",
  "withdraw.available.rate": "{credits} na credit · 1 credit = $1.00",
  "withdraw.minimum.shortfall":
    "Minimum ${minimum}. ${shortfall} pa ang kulang.",
  "withdraw.minimum.met": "Lampas na sa ${minimum} na minimum.",
  "withdraw.amount.label": "Magkano (credits)",
  "withdraw.amount.hint.floor": "Kahit ${minimum} man lang para makahiling.",
  "withdraw.amount.hint.range":
    "${minimum} hanggang ${available}, dalawang decimal lang.",
  "withdraw.cta": "Humiling ng ${amount}",
  "withdraw.requesting": "Humihiling",
  "withdraw.notInstant":
    "Ang paghiling ay hindi pagpapadala ng pera. May taong magbabayad sa Wise / PayPal mo nang manu-mano at siya ang magmamarka nito bilang tapos.",
  "withdraw.banner.requested":
    "Humiling ng ${amount}. Hiniling na sa Ripple na bayaran ka. Babayaran ka sa {masked} nang manu-mano, kaya hindi ito instant.",
  "withdraw.error.requestFailed": "Hindi naipadala ang hiling na iyon",
  "withdraw.error.network": "may problema sa network, walang naihiling.",

  // ═══ THE ONE OPEN REQUEST ════════════════════════════════════════════════
  "withdraw.open.asked": "Humiling ka ng ${amount}.",
  "withdraw.open.requestedOn":
    "Hiniling noong {date} · papunta sa {masked}. Binabayaran nang manu-mano, kaya hindi ito instant.",
  "withdraw.open.held":
    "${available} pa rin ang balanse mo. Walang nababawas. Sa halagang iyon, ${held} ang naghihintay na aprubahan at bayaran ng Ripple, at mababawas lang ito kapag nabayaran na. Isang bukas na hiling lang ang pwede sa isang pagkakataon: kapag nabayaran o nakansela na ito, pwede mo nang hingin ang natitira.",

  // ═══ THE LEDGER ══════════════════════════════════════════════════════════
  "history.title": "History ng withdrawal",
  "history.empty": "Wala pang withdrawal request.",
  "history.requestedOn": "Hiniling noong {date}",
  "history.requestedAndPaid":
    "Hiniling noong {date} · Binayaran nang manu-mano noong {settled}",
  "history.requestedAndCancelled":
    "Hiniling noong {date} · Kinansela noong {cancelled}",
  "history.reason": "Dahilan: {reason}",

  // ═══ WHERE THE MONEY GOES ════════════════════════════════════════════════
  "payout.title": "Saan ka binabayaran",
  "payout.change": "Palitan",
  "payout.method.label": "Paraan ng pagbabayad",
  "payout.email.label": "{method} email mo",
  "payout.save": "I-save",
  "payout.saving": "Sine-save",
  "payout.cancel": "Kanselahin",
  "payout.maskNote":
    "Laging bahagyang nakatago, kahit sa iyo. Ang mga bayad ay ipinapadala nang manu-mano, kaya ang isang typo ay ibang tao ang makakakuha ng pera mo.",
  "payout.banner.saved": "Na-save. Ipapadala ang mga bayad sa {masked}.",
  "payout.error.saveFailed": "Hindi na-save ang address na iyon",
  "payout.error.network": "may problema sa network, walang na-save.",

  // ═══ THE TAX CERTIFICATE ═════════════════════════════════════════════════
  "tax.title": "Tax form mo",
  "tax.loadFailed":
    "Hindi na-load ang status ng tax form mo. I-refresh para subukan ulit.",
  "tax.status.onFile": "Naka-file ang {label}",
  "tax.status.onFileSince": "Naka-file ang {label} mula {date}",
  "tax.status.none":
    "Wala pang naka-file na form. Pwede kang patuloy na kumita, pero naka-block ang mga withdrawal hangga't wala nito.",
  "tax.status.mismatch":
    "Binago mo ang sagot mo sa tanong tungkol sa US person mula nang i-file mo ito. Pakiupload ang form na tugma sa bago mong sagot. Mananatiling naka-file ang luma para sa mga bayad na naibigay na.",
  "tax.why":
    "Isang pirmadong form ang dapat naka-file bago ang unang bayad sa iyo, hindi pagkatapos. Sa labas ng US, ang form na iyon ay W-8BEN: pinapatunayan nito na hindi ka US person, hindi ito kailanman ipinapadala sa IRS, at itinatago lang ito ng Ripple.",
  "tax.needDestination":
    "Idagdag mo muna ang Wise / PayPal email mo: bahagi ang tanong tungkol sa buwis ng pag-set up kung saan ka babayaran.",
  "tax.usPerson.question": "US person ka ba?",
  "tax.usPerson.hint": "(US citizen, US resident, o US company)",
  "tax.usPerson.yes": "US person",
  "tax.usPerson.no": "Hindi US person",
  "tax.step1.title": "1 · Kunin ang blangkong form at pirmahan ito",
  "tax.form.blankLink": "Form {label} (PDF, mula sa IRS)",
  "tax.form.instructions": "Mga tagubilin",
  "tax.form.irsNote":
    "Bubuksan nito ang sariling website ng IRS. Ang Ripple ay hindi nagho-host o pumupuno ng tax form, at hindi makakapagbigay ng payo tungkol sa buwis.",
  "tax.step2.title": "2 · I-upload ang pirmado mong kopya",
  "tax.form.filing": "Nagfa-file ako ng {label}",
  "tax.upload.label": "I-upload ang pirmado mong tax form",
  "tax.upload.note":
    "Isang PDF, o malinaw na litrato ng pirmadong pahina (JPEG, PNG o HEIC). Hindi ito ipinapakita ng Ripple pabalik sa iyo: staff lang ang makakabukas nito, naitatala ang bawat pagbukas, at ang pag-upload ng bago ay pumapalit dito.",
  "tax.working": "Ginagawa",
  "tax.workingEllipsis": "Ginagawa…",
  "tax.banner.received":
    "Nakuha na. Naka-file na ang pirmadong form mo. Pwede ka nang humiling ng withdrawal kapag lampas ka na sa minimum.",
  "tax.error.answerFailed": "Hindi na-save ang sagot na iyon",
  "tax.error.uploadStartFailed": "Hindi nasimulan ang upload na iyon",
  "tax.error.uploadFailed": "hindi natapos ang upload. Subukan ulit.",
  "tax.error.saveFormFailed": "Hindi na-save ang form na iyon",
  "tax.error.networkSave": "may problema sa network, walang na-save.",
  "tax.error.networkUpload": "may problema sa network, walang na-upload.",

  // ═══ THE MONTH OF PAY ════════════════════════════════════════════════════
  "calendar.loading": "Nilo-load ang earnings calendar",
  "calendar.loadFailed": "Hindi na-load ang earnings calendar mo",

  // ═══ BEING STAFFED ═══════════════════════════════════════════════════════
  "staff.title": "Mga video editor",
  "staff.blurb":
    "Mag-imbita ng editor at italaga ang mga student na ineedit nilang video. Nakikita lang ng isang editor ang mga video ng nakatalagang student sa editing phase, hindi kailanman ang pera.",
  "staff.assignments.title": "Mga assignment ng student",
  "staff.invite.title": "Mag-imbita ng editor",
  "staff.invite.namePlaceholder": "Pangalan (opsyonal)",
  "staff.invite.cta": "Imbitahan",
  "staff.preferences.title": "Mga preference ng student sa editor",
  "staff.preferences.blurb":
    "Mga lumang naka-save na preference (kung meron). Ang mga editor ay itinatalaga ng mga leader, hindi pinipili ng mga creator.",
  "staff.preferences.unknownEditor": "Hindi kilalang editor",
  "staff.empty.rosterTab":
    "Wala pang editor. Mag-imbita ng isa sa Roster tab para makapagsimula.",
  "staff.empty.above":
    "Wala pang editor. Mag-imbita ng isa sa itaas para makapagsimula.",
  "staff.editor.studentCount.one": "{count} estudyante",
  "staff.editor.studentCount.many": "{count} na student",
  "staff.editor.noStudents": "Walang nakatalagang student.",
  "staff.editor.unassign": "Alisin ang student",
  "staff.editor.assignPlaceholder": "Magtalaga ng student…",
  "staff.error.loadFailed": "Hindi na-load ({status})",
  "staff.error.generic": "May nagkamali",
  "staff.error.inviteFailed": "Hindi na-imbitahan ang editor",
  "staff.error.assignFailed": "Hindi naitalaga",
  "staff.error.unassignFailed": "Hindi naalis sa pagkakatalaga",

  // ═══ /editor/assignments ═════════════════════════════════════════════════
  "assignments.title": "Mga assignment ng student",
  "assignments.blurb": "Magtalaga ng creator sa mga editor sa team mo.",
  // ═══ THE EARNINGS CALENDAR ═══════════════════════════════════════════════
  "calendar.title": "Kalendaryo ng kita",
  "calendar.subtitle": "Naipon kada araw · {month}",
  "calendar.overTime.title": "Kita sa paglipas ng panahon",
  "calendar.overTime.subtitle": "Lingguhang kita",
  "calendar.overTime.empty": "Walang kita sa window na ito",
  "calendar.overTime.emptyHint":
    "Palawakin ang range para maabot ang mga mas lumang post.",
  "calendar.error.loadFailed": "Hindi na-load ang kalendaryo",

  // The month pager and the Kalendaryo | Trend switch.
  "calendar.tabs.ariaLabel": "View ng kita",
  "calendar.tab.calendar": "Kalendaryo",
  "calendar.tab.overTime": "Trend",
  "calendar.pager.ariaLabel": "Buwan",
  "calendar.pager.prev": "Nakaraang buwan",
  "calendar.pager.next": "Susunod na buwan",

  // ⚠️ ONE INITIAL PER COLUMN, from Linggo, Lunes, Martes, Miyerkules,
  // Huwebes, Biyernes, Sabado. Filipino repeats L and M the way English
  // repeats S and T; that is the day name, not a bug.
  "calendar.weekday.sun": "L",
  "calendar.weekday.mon": "L",
  "calendar.weekday.tue": "M",
  "calendar.weekday.wed": "M",
  "calendar.weekday.thu": "H",
  "calendar.weekday.fri": "B",
  "calendar.weekday.sat": "S",

  "calendar.legend":
    "Ang mga araw na may bayad ay may money tint. May primary ring ang araw ngayon. Ang walang datos ay lumalabas na gitling, hindi $0.",
  "calendar.dayCount.posts": "{count} na post",
  "calendar.dayCount.jobs": "{count} na job",

  "calendar.stat.viewsToday": "Views ngayon",
  "calendar.stat.postsToday": "Na-publish ngayon",
  "calendar.stat.jobsToday": "Mga job ngayon",
  "calendar.stat.avgPerVideo": "Avg kada video",
  "calendar.stat.avgPerJob": "Avg kada job",
  "calendar.stat.lostThisMonth": "Nawala ngayong buwan",
  "calendar.stat.lostIn": "Nawala noong {month}",
  "calendar.day.lostCue": "nawala",
  "calendar.day.lossAria": "{amount} nawala",
  "calendar.nudge.today": "Mag-post ng {count} pa ngayon o mawawala ang {amount}",
  "calendar.loss.estimate": "Tantiya mula sa average na bayad mo kada video sa bawat deal. Kung wala pang history, ginagamit ang bayad sa deal, ang iba mong deal, o ang average ng Ripple.",
  "calendar.byDeal.title": "Ayon sa UGC Deal noong {month}",
  "calendar.byDeal.empty": "Walang kita mula sa deal.",

  "calendar.bestDay.label": "Pinakamagandang araw",
  "calendar.bestDay.empty": "Wala pang araw na may bayad",
  "calendar.bestWeek.label": "Pinakamagandang linggo",
  "calendar.bestWeek.empty": "Wala pang 7 araw na tuloy-tuloy",
  "calendar.bestWeek.hint": "Pinakamagandang 7 araw na sunod-sunod",
  "calendar.bestWeek.range": "{start} hanggang {end}",
  "calendar.projected.label": "Inaasahang kita",
  "calendar.projected.hint": "Kung maabot ang araw-araw na target",
  "calendar.projected.hintPast": "Ang puwedeng naibayad noong {month}",
  "calendar.earned.label": "Kitang nakuha na",
  "calendar.earned.hint": "Kinita ngayong buwan hanggang ngayon",
  "calendar.earned.hintPast": "Kinita noong {month}",

  // ═══ ADDED 2026-08-28 — see the note in this locale's workspace.ts. ═══════

  "withdraw.status.REQUESTED": "Nakabinbin",
  "withdraw.status.SETTLED": "Bayad na",
  "withdraw.status.CANCELLED": "Kanselado",
  "tax.who.W9":
    "Isang US person (mamamayan o residente ng US, o entidad na itinatag sa US).",
  "tax.who.W8BEN": "Isang indibidwal na hindi US person.",
  "tax.who.W8BENE": "Isang kompanya o ibang entidad na hindi US person.",

  "orgCharge.title": "Singil sa organisasyon",
  "orgCharge.blurb":
    "Hindi ka binabayaran ng Ripple ng credits para sa trabaho sa organisasyon. Magtakda ng default rate, tapos palitan ang video na mas madali o mas mahirap. Ang total ay gamit ang sariling rate ng bawat video.",
  "orgCharge.creditsPerVideo": "Default credits",
  "orgCharge.usdPerVideo": "Default USD",
  "orgCharge.save": "I-save ang rates",
  "orgCharge.saving": "Sine-save",
  "orgCharge.saved":
    "Na-save. Ang mga rate na ito ay para makalkula mo kung magkano ang utang ng organisasyon. Hindi ito binabayaran ng Ripple.",
  "orgCharge.error.saveFailed": "Hindi ma-save ang mga rate na iyon",
  "orgCharge.error.network": "problema sa network, walang na-save.",
  "orgCharge.creator": "Creator",
  "orgCharge.videos": "Mga na-edit na video",
  "orgCharge.creditsDue": "Credits",
  "orgCharge.usdDue": "USD",
  "orgCharge.emptyCreators": "Wala pang tapos na video para sa organisasyong ito.",
  "orgCharge.totals": "Kabuuan",
  "orgCharge.rateHint": "1 credit = $1.00. Ang default ang gamit sa bawat tapos na video hanggang magtakda ka ng ibang rate sa video na iyon.",


  "orgCharge.defaultTitle": "Default kada video",
  "orgCharge.perVideoTitle": "Bawat video",
  "orgCharge.perVideoHint":
    "Ang mas madaling video ay puwedeng mas mura kaysa default. Iwan sa default maliban kung iba ang rate na gusto mo.",
  "orgCharge.useDefault": "Gamitin ang default",
  "orgCharge.saveVideo": "I-save",
  "orgCharge.videoSaved":
    "Na-save ang rate ng video na iyon. Hindi ito binabayaran ng Ripple.",
  "orgCharge.usesDefault": "Default",
  "orgCharge.customRate": "Custom",

} satisfies Namespace;
