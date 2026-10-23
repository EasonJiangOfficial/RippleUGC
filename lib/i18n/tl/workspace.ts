/**
 * TAGALOG / FILIPINO — the `workspace` namespace. A PARTIAL of
 * lib/i18n/en/workspace.ts: same keys, same tokens, Filipino values.
 *
 * REGISTER: Taglish, as an editor in Manila actually reads it. English
 * technical loanwords (video, editor, upload, file, deadline, job, claim,
 * deliver, marketplace, settings) are the NORM here, not a failure to
 * translate. Second person is "mo/mong", never the stiff "inyong".
 *
 * ⛔ NEVER TRANSLATED, in every locale: Ripple, Discord, Drive, Google,
 * PayPal, TikTok, Instagram, YouTube.
 *
 * ⚠️ NO EM DASHES, same as the English file.
 */
import type { Namespace } from "../catalogue";

export const workspace = {
  "editorContact.waiting": "Naghihintay ng editor",
  "editorContact.editor": "Editor",
  "editorContact.unavailable": "Hindi available ang Discord username",
  "editorContact.copyLabel": "Kopyahin ang Discord mention ng editor",
  "editorContact.copied": "Nakopya",
  "editorContact.copy": "Kopyahin ang mention",

  "handOffNote.fieldLabel": "Mga note para sa editor mo (opsyonal)",
  "handOffNote.fieldPlaceholder": "Kahit anong dapat malaman ng editor mo: ang hook, pacing, music, kung ano ang tatanggalin.",
  "handOffNote.fromCreator": "Mga note mula sa creator",

  // ─── THE SHELL (app/editor/layout.tsx) ──────────────────────────────────
  "shell.nav.dashboard": "Buod",
  "shell.nav.jobs": "Mga job",
  "shell.nav.marketplace": "Pamilihan",
  "shell.nav.joinTeam": "Sumali sa team",
  "shell.nav.earnings": "Kita",
  "shell.nav.resources": "Mga materyal",
  "shell.nav.assignments": "Mga assignment",
  "shell.nav.clients": "Mga kliyente mo",
  "shell.role.editor": "Editor",
  "shell.role.headEditor": "Punong editor",

  // ─── SHARED FAILURE COPY ────────────────────────────────────────────────
  "common.error.load": "Hindi na-load ({status})",
  "common.error.generic": "May nagkamali",

  // ─── THE APPLICATION FORM ───────────────────────────────────────────────
  "application.question.optional": "Opsyonal",
  "application.email.notice":
    "Ie-email ka namin sa {email} pagkasang-ayon sa iyo. Iyan ang address ng Ripple account mo. Palitan mo iyan sa Settings, hindi dito.",
  "application.email.fallback": "ang email ng Ripple account mo",
  "application.selectPrompt": "Pumili…",

  "application.country.label": "Saan ka nakabase?",
  "application.country.help":
    "Ito ang nagtatakda ng wikang bubuksan ng editor workspace mo. Pwede mong palitan ang wika anumang oras sa Settings.",
  "application.country.placeholder": "Pumili ng bansa",
  "application.country.US": "Estados Unidos",
  "application.country.IN": "India",
  "application.country.PH": "Pilipinas",
  "application.country.PK": "Pakistan",
  "application.country.ID": "Indonesia",

  "application.portfolio.label": "Mga link ng portfolio o reel",
  "application.portfolio.help":
    "Ito ang pinakamahalaga. Isang reel, isang Drive folder, isang channel: kahit saan mapapanood ang mga tapos mong trabaho. Hanggang {max}.",
  "application.portfolio.linkLabel": "Link ng portfolio {index}",
  "application.portfolio.linkPlaceholder": "https://…",
  "application.portfolio.removeLink": "Alisin ang link {index}",
  "application.portfolio.addLink": "Magdagdag pa ng link",

  "application.years.label": "Ilang taon ka nang nag-eedit ng short-form video",
  "application.years.UNDER_1": "Wala pang isang taon",
  "application.years.ONE_TO_TWO": "1 hanggang 2 taon",
  "application.years.THREE_TO_FIVE": "3 hanggang 5 taon",
  "application.years.FIVE_PLUS": "5 taon o higit pa",

  "application.software.label": "Pangunahing software",
  "application.software.otherLabel": "Anong ibang software",
  "application.software.otherPlaceholder": "Alin?",
  // Product names. Identical in all five catalogues on purpose.
  "application.software.CAPCUT": "CapCut",
  "application.software.PREMIERE_PRO": "Premiere Pro",
  "application.software.AFTER_EFFECTS": "After Effects",
  "application.software.DAVINCI_RESOLVE": "DaVinci Resolve",
  "application.software.FINAL_CUT": "Final Cut Pro",
  "application.software.OTHER": "Iba pa",

  "application.capacity.label": "Ilang video ang kaya mong tapusin kada linggo",
  "application.capacity.help":
    "Maging totoo ka: ito ang basehan namin sa pagbibigay ng job sa iyo. Bukod doon, {max} job lang ang pwede mong hawakan nang sabay sa Ripple, kaya ang mas malaking bilang dito ay mas mabilis na turnaround, hindi mas mahabang pila.",
  "application.capacity.option": "{count} kada linggo",

  "application.turnaround.label": "Karaniwang turnaround sa isang video",
  "application.turnaround.help":
    "Mula sa pagkuha ng job hanggang sa pag-deliver nito. Ang sariling deadline ng Ripple ay {hours} oras. Sumagot ka nang totoo, mas mabuting malaman namin ngayon pa lang.",

  "application.turnaround.UNDER_24H": "Wala pang 24 oras",
  "application.turnaround.ONE_TO_TWO_DAYS": "1 hanggang 2 araw",
  "application.turnaround.TWO_TO_THREE_DAYS": "2 hanggang 3 araw",
  "application.turnaround.MORE_THAN_THREE_DAYS": "Higit sa 3 araw",

  "application.discord.label": "Handle sa Discord",
  "application.discord.help":
    "Sa Discord nagtatrabaho ang mga editor ng Ripple. Kailangan mo rin namang i-link ang Discord account mo kapag na-approve ka, kaya ito ang paraan namin para hanapin ka sa server.",
  "application.discord.placeholder": "yourhandle",

  "application.niches.label": "Pinakamalakas mong niche o style",
  "application.niches.help":
    "Fitness, finance, talking-head, gameplay, faceless: kung saan ka man pinakamabilis.",
  "application.niches.placeholder": "hal. fitness, talking-head, meme edits",

  "application.timezone.label": "Sona ng oras",

  "application.notes.label": "May iba pa bang dapat naming malaman",
  "application.notes.placeholder": "Opsyonal. Panatilihing maikli.",

  "application.submit.create": "Ipadala ang application ko",
  "application.submit.update": "I-update ang application ko",
  "application.footnote":
    "Bawat application ay binabasa ng tao. Walang pampubliko dito.",

  "application.error.portfolioRequired":
    "Magdagdag ng kahit isang link ng trabaho mo.",
  "application.error.portfolioScheme":
    "Ang mga link ay dapat magsimula sa http:// o https://",
  "application.error.countryRequired": "Piliin kung saan ka nakabase.",
  "application.error.pickOne": "Pumili ng isa.",
  "application.error.softwareRequired": "Pumili ng kahit isa.",
  "application.error.softwareOther": "Sabihin mo kung anong software.",
  "application.error.discordRequired": "Kailangan namin ang Discord handle mo.",

  // ─── THE APPLICATION CARD ───────────────────────────────────────────────
  "become.heading.none": "Mag-edit para sa Ripple",
  "become.heading.pending": "Natanggap ang application",
  "become.heading.approved": "Ripple editor ka na",
  "become.heading.revoked": "Naka-off ang editor access",
  "become.heading.rejected": "Hindi kami magpapatuloy",
  "become.none.intro":
    "Ang mga editor sa Ripple ay kumukuha ng editing job mula sa mga creator sa buong platform. Sagutan mo ito at may taong babasa nito nang isa-isa, kadalasan sa loob ng isang araw. Pwede kang sumali sa isang brand o community mamaya, bukod pa sa pangkalahatang pool.",
  "become.pending.body":
    "Nasa amin na ang application mo. Bawat editor ay inaaprubahan ng tao, kaya medyo matatagalan ito. Makukuha mo ang access sa editor workspace sa oras na makapasa ito. Sabay ring idadagdag ang Editor role mo sa Ripple Discord. Hanggang doon, creator ang pagkakakilala sa iyo sa Discord.",
  "become.pending.sentLabel": "Ang ipinadala mo",
  "become.pending.edit": "Baguhin ang mga sagot ko",
  "become.approved.body": "Aprubado ka na at nasa pangkalahatang pool ng Ripple. Tapusin ang maikling brief at bubukas ang queue ng trabaho mo.",
  "become.approved.cta": "Buksan ang onboarding mo",
  "become.revoked.body":
    "Naka-off ang editor access sa account na ito. Kung sa tingin mo ay mali ito, sagutin mo ang kahit anong email ng Ripple at titingnan namin.",
  "become.rejected.body": "Salamat sa pag-apply. Hindi namin ito ipagpapatuloy sa ngayon.",
  "become.backToDashboard": "Balik sa dashboard mo",
  "become.error.alreadyApproved": "Aprubadong Ripple editor ka na, kaya hindi na mababago ang application na ito.",
  "become.error.alreadyReviewed": "Nasuri na ang application na ito, kaya hindi na ito mababago. Sumagot sa kahit anong email ng Ripple at titingnan namin.",
  "become.error.generic": "May nagkamali. Subukan ulit.",
  "become.loading": "Naglo-load",

  // ─── THE ANSWERS, READ BACK ─────────────────────────────────────────────
  "summary.empty":
    "Walang application na naka-file. Direktang idinagdag ng admin ang editor na ito.",
  "summary.row.portfolio": "Portfolio",
  "summary.row.experience": "Karanasan",
  "summary.row.software": "Software",
  "summary.row.capacity": "Kapasidad",
  "summary.row.turnaround": "Oras ng pagtapos",
  "summary.row.discord": "Discord",
  "summary.row.niches": "Mga niche",
  "summary.row.timezone": "Sona ng oras",
  "summary.row.notes": "Mga tala",
  "summary.portfolio.none": "Walang magamit na link.",
  "summary.portfolio.droppedOne":
    "{count} link ang hindi http(s) kaya hindi ipinapakita.",
  "summary.portfolio.droppedMany":
    "{count} na link ang hindi http(s) kaya hindi ipinapakita.",
  "summary.software.other": "Iba pa",
  "summary.capacity.one": "{count} video / linggo",
  "summary.capacity.many": "{count} na video / linggo",

  // ─── DRIVE FOLDERS ──────────────────────────────────────────────────────
  "drive.title": "Mga Drive folder",
  "drive.intro":
    "Palitan kung aling mga Google Drive folder ang binabantayan ng auto-poster para sa creator na ito. Ang READY folder ang pinagkukunan ng mga video; ang RAW folder ay hindi kailanman ini-import.",
  "drive.empty":
    "Wala pang UGC deal na binabantayan sa Drive ang creator na ito.",
  "drive.loading": "Nilo-load ang mga Drive folder",
  "drive.status.active": "Aktibo ang auto-import",
  "drive.status.paused": "Naka-pause ang auto-import",
  "drive.status.notConnected":
    "Hindi konektado ang Drive, hindi beripikado ang mga save",
  "drive.field.mainId": "ID ng main folder",
  "drive.field.mainName": "Pangalan ng main folder",
  "drive.field.readyId": "ID ng READY folder (pinagkukunan ng import)",
  "drive.field.readyName": "Pangalan ng READY folder",
  "drive.field.rawId": "ID ng RAW folder (hindi kailanman ini-import)",
  "drive.field.rawName": "Pangalan ng RAW folder",
  "drive.save": "I-save ang mga folder",
  "drive.saved": "Na-update ang mga Drive folder",
  "drive.error.save": "Hindi na-save ang mga Drive folder",

  // ─── JOIN A TEAM ────────────────────────────────────────────────────────
  "orgs.title": "Sumali sa team",
  "orgs.description":
    "Ilagay ang team code na ibinigay sa iyo ng brand o community mo para sumali sa workspace nila.",
  "orgs.joined":
    "Sumali ka na sa {name}. Mananatiling ang orihinal mong org ang aktibong workspace mo maliban kung palitan ito ng admin.",
  "orgs.code.title": "May team code ka?",
  "orgs.code.subtitle":
    "Ilagay ang code na ibinigay sa iyo ng brand o community mo para direktang sumali sa team nila.",
  "orgs.code.label": "Code ng team",
  "orgs.code.submit": "Sumali",
  "orgs.error.invalidCode":
    "Hindi valid ang code na iyan. I-double check mo sa team mo.",
  "orgs.error.codeExpired":
    "Expired na ang code na ito. Humingi ka ng bago sa team mo.",
  "orgs.error.codeRevoked":
    "Hindi na aktibo ang code na ito. Humingi ka ng bago sa team mo.",
  "orgs.error.codeExhausted": "Naabot na ng code na ito ang limit sa paggamit.",
  "orgs.error.alreadyMember": "Miyembro ka na ng team na iyan.",
  "orgs.error.crossOrgConflict":
    "May puwesto ka na sa ibang Ripple team at isang editor workspace lang ang pwede mong hawakan. Pakiusapan ang admin na ayusin muna ang mga puwesto mo.",
  "orgs.error.joinFailed":
    "Hindi ka nakasali gamit ang code na iyan. Subukan ulit.",
  "orgs.error.network": "May problema sa network. Pakisubukan ulit.",

  // ─── ONBOARDING ─────────────────────────────────────────────────────────
  "onboarding.loading": "Nilo-load ang onboarding checklist mo",
  "onboarding.error.body":
    "Hindi na-load ang onboarding checklist mo. I-refresh para subukan ulit.",
  "onboarding.error.retry": "Subukan ulit",
  "onboarding.checklist.title": "Ang checklist mo",
  "onboarding.checklist.complete":
    "Handa ka na: pwede ka nang mag-claim ng job sa marketplace.",
  "onboarding.checklist.incomplete":
    "Tapusin lahat ng nasa ibaba bago ka makapag-claim ng job sa marketplace.",
  "onboarding.discord.title": "Sumali sa Ripple Discord",
  "onboarding.discord.done":
    "Nasa Ripple Discord ka na. Naka-set up na ang editor role at private channel mo.",
  "onboarding.page.title": "Mag-set up bilang Ripple editor",
  "onboarding.page.intro":
    "Basahin ang apat na card sa ibaba, tapos tapusin ang checklist. Pwede ka nang mag-claim ng job kapag tapos na ang checklist.",
  "onboarding.page.stepsLabel": "Paano gumagana ang pag-eedit sa Ripple",
  "onboarding.page.loading": "Nilo-load",
  "onboarding.page.acknowledged": "Nabasa mo na ito.",
  "onboarding.page.acknowledge": "Nabasa ko na ito",
  "onboarding.page.error": "May nagkamali. Subukan ulit.",

  // ─── PUT THE PAGE AWAY / BRING IT BACK ──────────────────────────────────
  // "onboarding.title" is ALSO the nav row label and the Settings card
  // heading, so it stays one word.
  "onboarding.title": "Onboarding",
  "onboarding.putAway.body":
    "Tapos na ang lahat ng hakbang. Itago mo na ang page na ito kapag tapos ka na dito. Pwede mo itong ibalik sa Mga setting.",
  "onboarding.putAway.action": "Itago ang onboarding",
  "onboarding.bringBack.body":
    "Itinago mo ang onboarding. Ibalik ito para tingnan ang setup mo.",
  "onboarding.bringBack.action": "Ibalik",

  // ─── ONE CREATOR'S PLANNER ──────────────────────────────────────────────
  "creator.error.notAssigned": "Hindi nakatalaga sa iyo ang student na ito.",
  "creator.loading": "Nilo-load ang student na ito",
  "creator.tile.inEditing": "Ini-edit",
  "creator.tile.videosEdited": "Mga video na na-edit (30d)",
  "creator.tile.avgEditTime": "Karaniwang oras ng edit",
  "creator.tile.inEditingNow": "Ini-edit ngayon",

  // ─── SETTINGS ───────────────────────────────────────────────────────────
  "settings.title": "Mga setting",
  "settings.description":
    "Ang wika mo, ang Discord connection mo at ang mga notification preference mo.",

  // ─── THE EDITOR COURSE ──────────────────────────────────────────────────
  "course.loading": "Nilo-load ang course",
  // ─── SETTINGS: LANGUAGE ─────────────────────────────────────────────────
  "settings.language.title": "Wika",
  "settings.language.rowLabel": "Wika ng editor workspace mo",
  "settings.language.help":
    "Binabago nito ang mga salita sa mga editor page mo lang. Ang mga video brief, pangalan at link ay nananatili nang eksakto kung paano isinulat.",
  "settings.language.error.save": "Hindi na-save iyon. Subukan ulit.",
  "settings.language.notReady": "{language} (hindi pa naisasalin)",

  // ─── SETTINGS: NOTIFICATIONS ────────────────────────────────────────────
  "settings.notifications.title": "Mga notification",
  "settings.notifications.error.load":
    "Hindi na-load ang mga notification preference mo. I-refresh ang page para subukan ulit.",
  "settings.notifications.email.label":
    "I-email ako kapag may bagong job na na-post",
  "settings.notifications.email.help":
    "Isang email kada job, ipinapadala sa bawat editor na pwedeng mag-claim nito. I-off ito para tumigil ang mga email at manatiling pareho ang lahat ng iba.",

  // ─── THE NOTIFICATION INBOX ─────────────────────────────────────────────
  "inbox.bell": "Mga notification",
  "inbox.title": "Mga notification",
  "inbox.markAllRead": "Markahang nabasa lahat",
  "inbox.empty": "Wala pang notification",
  "inbox.loading": "Nilo-load ang mga notification",
  "inbox.osTitle.one": "Bagong notification",
  "inbox.osTitle.many": "{count} na bagong notification",

  // ─── SHARED OVERLAY CHROME ──────────────────────────────────────────────
  "overlay.close": "Isara",

  // ─── THE EDITOR DASHBOARD ───────────────────────────────────────────────
  "dashboard.greeting.morning": "Magandang umaga, {name}",
  "dashboard.greeting.afternoon": "Magandang hapon, {name}",
  "dashboard.greeting.evening": "Magandang gabi, {name}",
  "dashboard.subtitle":
    "Ang editing workspace mo: throughput at queue sa isang tingin.",

  "dashboard.period.label": "Panahon",
  "dashboard.period.7d": "7 araw",
  "dashboard.period.30d": "30 araw",
  "dashboard.period.90d": "90 araw",

  "dashboard.tile.earned": "Kinita ({period})",
  "dashboard.tile.videosEdited": "Mga video na na-edit",
  "dashboard.tile.avgEditTime": "Karaniwang oras ng edit",
  "dashboard.tile.inEditing": "Ini-edit",

  "dashboard.section.throughput.eyebrow": "Dami ng natapos",
  "dashboard.section.throughput.title": "Mga edit at queue",
  "dashboard.section.quality.eyebrow": "Kalidad",
  "dashboard.section.quality.title": "Saan napupunta ang oras",
  "dashboard.section.record.eyebrow": "Talaan",
  "dashboard.section.record.title": "Ang mga natapos mo",
  "dashboard.section.clients.eyebrow": "Mga kliyente",
  "dashboard.section.clients.title": "Mga nakatalagang kliyente ({count})",

  "dashboard.trend.title": "Mga natapos na edit ({period})",
  "dashboard.trend.emptyHint":
    "Bawat araw na may natapos kang edit ay nagdadagdag ng punto sa linyang ito.",

  "dashboard.queue.title": "Snapshot ng queue",
  "dashboard.queue.emptyHint":
    "Lalabas dito ang mga video na naghihintay sa iyo, ini-edit, o nasa revision, sa oras na dumating sila.",
  "dashboard.queue.emptyDefault": "Walang laman ang queue",
  "dashboard.queue.centerLabel": "Kabuuan ng queue",
  "dashboard.queue.total": "{count} sa kabuuan",
  "dashboard.queue.notStarted": "Hindi pa nasisimulang i-edit",

  "dashboard.editTime.title":
    "Spread ng oras ng edit, bawas ang mga break ({period})",
  "dashboard.editTime.emptyHint":
    "Bawat natapos na edit ay nadadagdag dito, bawas ang mga break na kinuha mo.",
  "dashboard.revisions.title": "Mga revision kada edit ({period})",
  "dashboard.revisions.emptyHint":
    "Mapupuno ito kapag nagsimula nang magbalik ang mga creator ng edit para sa pagbabago.",

  "dashboard.distribution.sampleNoun": "natapos na edit",
  "dashboard.distribution.sampleCount": "{count} na {noun}",
  "dashboard.distribution.thin":
    "Kulang pa ang datos para makapagpakita ng spread.",
  "dashboard.distribution.thinNeeded":
    "{count} sa {min} na {noun} ang kailangan",
  "dashboard.distribution.tooltipUnit": "edit",

  "dashboard.byClient.title": "Ayon sa kliyente ({period})",
  "dashboard.byClient.empty": "Wala pang aktibidad ng kliyente",
  "dashboard.byClient.emptyHint":
    "Bawat creator na may natapos kang edit sa window na ito ay lalabas dito kasama ang bilang nila.",

  "dashboard.person.emptyDefault": "Wala pang datos",
  "dashboard.person.total": "Kabuuan",
  "dashboard.person.inEditing": "ini-edit",

  "dashboard.activity.title": "Kamakailang aktibidad",
  "dashboard.activity.empty": "Walang kamakailang aktibidad",
  "dashboard.activity.emptyHint":
    "Ang mga edit na sinimulan at tinapos mo ay naitatala dito, pinakabago muna.",

  "dashboard.handback.label": "Naisauli (huling {days} araw)",
  "dashboard.handback.none": "Wala pang natapos o naisauling job.",
  "dashboard.handback.count": "{releases} sa {decided} na job",
  "dashboard.handback.rate":
    "{pct}% ng mga job na tinapos o isinauli mo sa huling {days} araw.",
  "dashboard.handback.note":
    "Ang isang card na ito ay laging sumasaklaw sa huling {days} araw. Hindi ito sumusunod sa period selector sa itaas.",

  "dashboard.clients.empty": "Wala pang nakatalagang kliyente",
  "dashboard.clients.emptyHint":
    "Sa oras na magtalaga ng kliyente sa iyo ang brand o community mo, lalabas sila dito.",

  "dashboard.empty.noDataForPeriod": "Walang datos para sa panahong ito",

  "dashboard.error.dashboard": "Hindi na-load ang dashboard ({status})",
  "dashboard.error.students": "Hindi na-load ang mga student ({status})",
  "dashboard.error.performance": "Hindi na-load ang performance ({status})",

  // ═══ ADDED 2026-08-28 — the second translation pass. Owner: *"not everything
  // is fully translated"*. Everything below was rendered in English on an
  // editor screen before this pass; the sweep that found it is a locale-vs-
  // English DIFF of the live pages, not a source scan.

  "shell.account.menu": "Menu ng user",
  "shell.account.settings": "Mga setting",
  "shell.account.darkMode": "Madilim na tema",
  "shell.account.lightMode": "Maliwanag na tema",
  "shell.account.signOut": "Lumabas sa account",
  "shell.account.creator": "Creator",
  "shell.account.disableCreator": "I-off ang creator account",
  "course.empty": "Wala pang laman ang course.",
  "dashboard.person.avg": "karaniwan",
  "onboarding.step.howWorkArrives.title": "Paano ka nakakakuha ng trabaho",
  "onboarding.step.howWorkArrives.body":
    "May dalawang paraan kung paano dumarating sa iyo ang trabaho. Puwede kang italaga ng punong editor sa isang creator: pumapasok sa queue mo ang mga post nila kapag naibigay na ng creator ang mga clip, at wala kang kailangang gawin. O buksan mo ang Pamilihan sa sidebar at ikaw mismo ang kukuha ng bukas na trabaho. Bubukas ang pagkuha kapag natapos mo na ang pahinang ito at ang mga hakbang sa ibaba nito.",
  "onboarding.step.theRoundTrip.title": "Ang buong ikot",
  "onboarding.step.theRoundTrip.body":
    "Buksan ang post, pindutin ang Start, at lilipat ito sa In progress. Kapag na-upload mo na ang cut mo, pindutin ang Finish. Ibabalik nito ang post sa creator para sa feedback. Hangga't hindi mo pinipindot ang Finish, nakahawak ang post at walang naipa-publish.",
  "onboarding.step.revisions.title": "Bumabalik sa iyo ang mga revision",
  "onboarding.step.revisions.body":
    "Puwedeng humingi ng revision ang creator. Babalik ang post sa queue mo sa parehong pwesto, kasama ang mga tala nila. Basahin muna ang mga tala bago mo muling buksan ang timeline.",
  "onboarding.step.theBar.title": "Ang pamantayan",
  "onboarding.step.theBar.body":
    "Tumbasan ang dating istilo ng creator, panatilihin ang hook sa unang dalawang segundo, at ihatid ito sa loob ng oras na sinabi mo sa aplikasyon mo. Kung may humaharang sa iyo, sabihin mo ito sa post sa halip na manahimik.",
  "planner.empty.title": "Wala pang maipapakita",
  "planner.empty.editor":
    "Kapag may ibinigay na video ang isang creator para i-edit, lalabas ito rito.",
  "planner.empty.staff":
    "Lalabas dito ang mga post na ginagawa ng mga creator mo.",
  "planner.count.one": "{count} post",
  "planner.count.many": "{count} na post",
  "planner.total": "{count} na post",
  "planner.reference.none": "Walang sanggunian",
  "planner.openVideo": "Buksan ang video",
  "planner.startEditing": "Simulan ang pag-edit",
  "planner.starting": "Sinisimulan…",
  "planner.deliver": "Ipadala ang tapos na video",
  "planner.sending": "Ipinapadala…",
  "planner.showLess": "Bawasan",
  "planner.showAll": "Ipakita lahat ({count})",
  "planner.openRow": "Buksan ang detalye ng post: {caption}",
  "planner.brand.uncategorized": "walang kategorya",
  "planner.untitled": "(walang pamagat)",
  "planner.phase.NOT_STARTED": "Hindi pa nasisimulan",
  "planner.phase.FILMING": "Kinukunan",
  "planner.phase.EDITING": "Ini-edit",
  "planner.phase.FEEDBACK": "Feedback",
  "planner.phase.ERROR": "Error sa pag-publish",
  "planner.phase.POSTED": "Nai-post na",
  "planner.error.notYours":
    "Ibang editor ang may hawak ng session na ito, kaya hindi na ito sa iyo para ipadala.",
  "planner.error.save": "Hindi na-save iyon ({status}). Subukan ulit.",
  "planner.error.network": "May problema sa network. Subukan ulit.",
  "planner.error.load": "Hindi na-load",
  "planner.state.notStarted": "Hindi pa nasisimulang i-edit",
  "planner.state.inProgress": "Ini-edit",
  "planner.state.done": "Tapos na",
  "planner.revisions.none": "Walang revision",
  "planner.revisions.one": "1 revision",
  "planner.revisions.many": "2+ na revision",
  "discord.description":
    "Ikonekta ang Discord account mo para makilala ka ng Ripple bot kapag ginamit mo ang /remind at /note. Hindi binubuksan ng pagkonekta ang mga pribadong channel mo. Nagagawa ang mga iyon pagkatapos mong {joinLink}.",
  "discord.joinLink": "sumali sa Ripple server",
  "discord.checking": "Tinitingnan ang koneksyon mo sa Discord...",
  "discord.loadFailed": "Hindi namin nabasa ang koneksyon mo sa Discord ngayon.",
  "discord.retry": "Subukan ulit",
  "discord.connectedAs": "Nakakonekta bilang {name}",
  "discord.connectedGeneric": "Nakakonekta ang Discord account",
  "discord.connectedOn": "Nakakonekta noong {date}",
  "discord.connectedShort": "Nakakonekta",
  "discord.disconnect": "Idiskonekta",
  "discord.disconnect.title": "Idiskonekta ang Discord account na ito?",
  "discord.disconnect.body1":
    "Hindi na malalaman ng Ripple bot sa Discord kung sino ka, kaya hindi na gagana sa iyo ang /remind at /note hangga't hindi ka muling kumonekta ng account. Hindi apektado ang araw-araw na digest at mga alert mo sa Discord, dahil napupunta ang mga iyon sa buong channel.",
  "discord.disconnect.body2":
    "Pinapalaya rin ng pagdiskonekta ang Discord account na ito, kaya puwede itong ikonekta ulit sa isang Ripple account, ikaw man o iba.",
  "discord.disconnect.confirm": "Oo, idiskonekta",
  "discord.disconnect.working": "Idinidiskonekta...",
  "discord.disconnect.cancel": "Kanselahin",
  "discord.notConfigured.title": "Hindi pa naka-on ang pagkonekta sa Discord",
  "discord.notConfigured.body":
    "Wala pang naka-set up na Discord app ang site na ito, kaya wala pang mapagkokonektahan. Walang mali sa ginawa mo.",
  "discord.notConnected":
    "Hindi nakakonekta. Ang Discord account id mo lang ang itinatago namin. Hindi kami nagpo-post bilang ikaw, at hindi kami nag-iimbak ng Discord token. Nagagawa ang mga pribadong channel pagkatapos mong {joinLink}.",
  "discord.connect": "Ikonekta ang Discord",
  "discord.consentNotice":
    "Magtatanong ang Discord kung puwede kaming sumali sa mga server para sa iyo. Iyon ang pahintulot na ginagamit namin para idagdag ka sa Ripple server, at wala kaming ibang ginagawa dito.",
  "discord.setupWait":
    "Nasa server ka agad. Ang role mo at ang mga pribadong channel mo ay ginagawa ng isang check na tumatakbo tuwing 10 minuto, kaya maghintay ng ilang minuto.",
  "discord.joinFaster":
    "Nagmamadali? Kung sasali ka gamit ang link sa itaas, makukuha mo agad ang role mo.",
  "discord.server.member.title":
    "Nasa Ripple server ka",
  "discord.server.member.body":
    "Nakakonekta ang account mo at nasa server ka, kaya tapos na ang dalawang bahagi at walang nakaharang dito sa bayad mo.",
  "discord.server.setup.title":
    "Nasa server ka, inihahanda ka pa namin",
  "discord.server.setup.body":
    "Nakakonekta ang account mo at nasa Ripple server ka, kaya walang nakaharang dito sa bayad mo. Ang role mo at ang mga pribadong channel mo ay ginagawa ng isang check na tumatakbo tuwing 10 minuto. Maghintay ng ilang minuto; wala kang kailangang gawin.",
  "discord.server.missing.title":
    "Hindi ka pa sumasali sa Ripple server",
  "discord.server.missing.body":
    "Nakakonekta ang account mo, pero wala ka sa Ripple server, at sarado ang bayad hangga't wala ka roon. Isang click lang ang pagsali.",
  "discord.server.unknown.title":
    "Hindi namin masuri ang Ripple server",
  "discord.server.unknown.body":
    "Nakakonekta ang account mo. Hindi namin natanong sa Discord kung nasa Ripple server ka. Kasalanan namin iyon, hindi sa iyo. Subukan ulit mamaya, o sumali na mismo ngayon.",
  "resources.title": "Mga materyal",
  "resources.description":
    "Mga materyal na ibinahagi ng team mo. Buksan o i-download ang alinman dito.",
  "resources.allResources": "Lahat ng materyal",
  "resources.empty.title": "Wala pa rito",
  "resources.empty.body":
    "Magdadagdag ang team mo ng mga materyal dito. Kapag nagawa na nila, puwede mo nang buksan at i-download ang mga ito sa pahinang ito.",
  "resources.error.notFound":
    "Wala na ang folder na iyon. Bumalik sa Lahat ng materyal.",

  // ─── Resources: loading, the download action and every refusal class. ───

  "resources.loading": "Nilo-load…",
  "resources.download": "I-download",
  "resources.downloadTitle": "I-download ang {title}",
  "resources.retry": "Subukan ulit",
  "resources.hidden.title": "Naka-off ang mga materyal",
  "resources.hidden.body":
    "Ni-off ng organisasyon mo ang mga materyal para sa role mo. Hilingin sa isang owner o manager na i-on ito ulit.",
  "resources.error.unauthenticated":
    "Nag-expire na ang session mo. Mag-sign in ulit para makita ang mga materyal.",
  "resources.error.notEntitled":
    "Wala kang access sa mga materyal. Magtanong sa isang owner o manager ng organisasyon mo.",
  "resources.error.refused": "Hindi mabuksan ang mga materyal. Walang nabago.",
  "resources.error.server":
    "May nagkamali sa panig namin. Subukan ulit maya-maya.",
  "resources.error.network":
    "Hindi maabot ang server. Tingnan ang koneksyon mo at subukan ulit.",

  // ─── How long an edit took, and how long ago it finished. ───────────────

  "timing.took": "tumagal ng {duration}",
  "timing.tookWithBreak": "tumagal ng {duration} · {count} pahinga",
  "timing.tookWithBreaks": "tumagal ng {duration} · {count} na pahinga",
  "activity.justNow": "Ngayon lang",
  "activity.minutesAgo": "{count}m ang nakalipas",
  "activity.hoursAgo": "{count}h ang nakalipas",
  "activity.daysAgo": "{count}d ang nakalipas",
} satisfies Namespace;
