export const meta = {
  name: 'v2-hunt',
  description: 'The V2 launch bug hunt: twelve Fable hunters, one per stream, each in its own sealed lane, black box and white box against the checklists and maps, then a Fable verifier per stream that reproduces every finding from the repro alone and spot-checks the passes; four lanes at a time',
  phases: [{ title: 'Hunt', detail: 'one Fable hunter per stream, sealed lane' }, { title: 'Verify', detail: 'one Fable verifier per stream, fresh lane' }],
}
const QA = '/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/v2-qa'
const SCRATCH = '/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/56ee4dfb-0d9f-4525-a850-67629ae463f7/scratchpad'
const SLOTS = [{ port: 3101, stub: 4101 }, { port: 3102, stub: 4102 }, { port: 3103, stub: 4103 }, { port: 3104, stub: 4104 }]
const MAX_SLOTS = (args && args.slots) || 4

const STREAMS = [
  { key: 'boosted-rail', delicate: true, roles: 'publish', checklists: ['qa-checklists/boosted.md (sections A, B, C, E)'], maps: ['qa-maps/boosted-deals-boosted-ugc-de.md'] },
  { key: 'boosted-writeback', delicate: true, roles: 'publish,housekeeping', checklists: ['qa-checklists/boosted.md (sections D, E)'], maps: ['qa-maps/boosted-deals-boosted-ugc-de.md'] },
  { key: 'editing-intake', delicate: true, roles: 'none', checklists: ['qa-checklists/editing.md (sections A, D)'], maps: ['qa-maps/auto-editing-creator-ripple-.md'] },
  { key: 'editing-assignment', delicate: true, roles: 'housekeeping', checklists: ['qa-checklists/editing.md (sections B, D)'], maps: ['qa-maps/auto-editing-creator-ripple-.md'] },
  { key: 'editing-delivery-and-money-out', delicate: true, roles: 'housekeeping', checklists: ['qa-checklists/editing.md (sections C, D)'], maps: ['qa-maps/auto-editing-creator-ripple-.md'] },
  { key: 'credits-plans-billing', delicate: true, roles: 'housekeeping', checklists: ['qa-checklists/credits-plans-billing.md'], maps: ['qa-maps/credits-plans-billing-v-bran.md'] },
  { key: 'publishing', delicate: false, roles: 'publish', checklists: ['qa-checklists/publishing.md'], maps: ['qa-maps/non-boosted-publishing-compo.md'] },
  { key: 'workers-crons', delicate: false, roles: 'as each line names; two worker processes for the lock lines', checklists: ['qa-checklists/workers-crons.md'], maps: ['qa-maps/workers-crons-the-railway-wo.md'] },
  { key: 'tenancy-and-security', delicate: true, roles: 'none', checklists: ['qa-checklists/tenancy-and-security.md'], maps: ['qa-maps/admin-org-security-v-branch-.md'] },
  { key: 'discord-notifications', delicate: false, roles: 'housekeeping', checklists: ['qa-checklists/discord-notifications.md'], maps: ['qa-maps/discord-notifications-the-di.md'] },
  { key: 'onboarding', delicate: false, roles: 'none', checklists: ['NONE YET: you write it first (see your brief)'], maps: ['qa-maps/onboarding-gating-creator-on.md (pre-rebuild map; the code at HEAD wins)'] },
  { key: 'journey', delicate: false, roles: 'publish', checklists: ['NONE: two personas, screen by screen'], maps: ['every map, skim'] },
]

const RULES = (slot, lane) => `
## Ground rules (sealed lane ${lane} on port ${slot.port}, stub ${slot.stub})
- Checkout: ${QA} (branch v2/qa, launch code merged in). Read docs/QA-ENV.md first, especially "Running lanes in parallel", and follow it exactly: QA_LANE=${lane} QA_PORT=${slot.port} QA_STUB_PORT=${slot.stub} scripts/qa/infra/up.sh, and when your stream needs the worker add QA_WORKER=1 WORKER_ROLES=<exactly the roles you need> (each lane has its own Redis logical database, so lanes' workers never share a queue; WORKER_ROLES unset refuses to boot by design); export the same three values in your shell for every later command; reset with scripts/qa/infra/reset-lane-db.sh ${lane}; arm stub knobs on YOUR stub only (POST http://localhost:${slot.stub}/qa/knobs); read recorded vendor calls from YOUR stub (/qa/recorded); scripts/qa/infra/down.sh ${lane} --containers when you finish (that stops only YOUR lane's app, worker, stub and Redis; never run down.sh without a lane name, that would stop the shared database everyone uses). Your lane's Redis is its own container on port 63801 + (QA_PORT - 3100), derived for you. The stub's DEFAULTS are two deliberate lies: RapidAPI answers 402 and Supabase 403 until you arm them otherwise (POST /qa/knobs); sheets.shortRows and oauth.tokenError look armed but are inert; an ingest or inspiration failure under the defaults is the fixture, not a finding. Sweeps and crons are plain functions: prefer invoking them directly from a qa.sh tsx script against your lane database with an injected clock, and use the live worker only when queue semantics themselves are under test. Every process you start carries the guard: source env.sh and use the qa.sh wrapper verbs (next, worker, vitest, playwright, tsx, tsc) or plain npx from the sealed shell. NEVER prefix any command with your own NODE_OPTIONS in this worktree: NODE_OPTIONS carries the guard and a prefix silently replaces it (the heap flag is already inside QA_NODE_OPTIONS). Before your first real command run: node -e "console.log(globalThis.__qaPreflightInstalled)" and require true. A process without the guard banner in its log is not a QA process, stop and fix your command. Never touch port 3000 (the owner's dev server), never the owner's database ripplev2, never max@ripple.local, never production hosts, never pkill -f, never .env.local, never print secrets. Use the QA seed accounts from scripts/qa/seed (read it) or mint your own in your lane database.
- You FIND, you do not FIX product code. Your white-box evidence is failing tests under __tests__/qa/${lane}/** (they run with vitest.qa.config.ts, never the main suite), plus scripts under ${SCRATCH}/qa-hunt/${lane}/. You may commit ONLY __tests__/qa/${lane}/** by explicit filename on v2/qa (never push, never stash, never touch other paths). Product code you must not edit; if a test seam is truly missing, record it as a finding of its own.
- Clocks: sweeps and crons take an injected now where the map says so; never wait wall-clock for a deadline. Money: run the reconciler (scripts/qa/seed/reconcile.mts against your lane DB) after every scenario that moves credits or earnings and record the verdict per scenario.
- Every FINDING carries, in this order: id (${lane}-NN), title, severity per the rubric in qa-checklists/registers.md (BLOCKER / SERIOUS / MINOR), user-visible symptom, WHAT THE USER IS TOLD (the exact copy), repro (exact commands, accounts, WORKER_ROLES, lane database, stub knobs; a stranger must be able to replay it in a fresh lane), suspected cause (file:line), invariant broken, the failing test path if you wrote one. A finding without a replayable repro is a note, not a finding.
- Registers first: qa-checklists/registers.md lists what is BY DESIGN (cite the ruling, never file it) and the KNOWN defects (confirm once with a repro, do not re-derive). The owner has already answered: both editing rails coexist at launch; boosted views on non-YouTube platforms are a known gap (record what the creator sees, do not file); onboarding at launch is the rebuilt sequential roadmap.
- Coverage ledger: ${SCRATCH}/qa-ledger/${lane}.md, one line per checklist line with a verdict: pass / fail (finding id) / blocked (why) / by-design (ruling). Lines you did not reach are "not reached" with the reason. The ledger is the deliverable as much as the findings.
- No task tracker. Return exactly what the schema asks; the long form lives in the ledger file.
`

const HUNT_SCHEMA = {
  type: 'object',
  properties: {
    stream: { type: 'string' },
    ledgerPath: { type: 'string' },
    coverage: { type: 'object', properties: { lines: { type: 'number' }, pass: { type: 'number' }, fail: { type: 'number' }, blocked: { type: 'number' }, byDesign: { type: 'number' }, notReached: { type: 'number' } }, required: ['lines', 'pass', 'fail', 'blocked', 'byDesign', 'notReached'] },
    findings: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, severity: { type: 'string' }, symptom: { type: 'string' }, userTold: { type: 'string' }, repro: { type: 'string' }, cause: { type: 'string' }, invariant: { type: 'string' }, testPath: { type: 'string' } }, required: ['id', 'title', 'severity', 'symptom', 'userTold', 'repro', 'cause', 'invariant'] } },
    byDesign: { type: 'array', items: { type: 'string' } },
    blocked: { type: 'array', items: { type: 'string' } },
    reconciler: { type: 'string' },
    commits: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
  required: ['stream', 'ledgerPath', 'coverage', 'findings', 'byDesign', 'blocked', 'reconciler'],
}
const VERIFY_SCHEMA = {
  type: 'object',
  properties: {
    stream: { type: 'string' },
    verdicts: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, verdict: { type: 'string', description: 'confirmed | refuted | by-design | blocked' }, severity: { type: 'string' }, evidence: { type: 'string' } }, required: ['id', 'verdict', 'severity', 'evidence'] } },
    missed: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, severity: { type: 'string' }, repro: { type: 'string' }, cause: { type: 'string' } }, required: ['title', 'severity', 'repro'] } },
    spotChecks: { type: 'string' },
    notes: { type: 'string' },
  },
  required: ['stream', 'verdicts', 'missed', 'spotChecks'],
}

const huntBrief = (s) => `
## Hunt: stream ${s.key}${s.delicate ? ' (DELICATE: the owner named this flow; nothing may be missed)' : ''}
Owner, 2026-09-04: "scan through v2 smartly and extensively... test everything... find as many bugs... diagnose, test extensively"; "the most delicate parts of v2 are the boosted ugc deals with autowarmup and posting and also the auto editing system"; "I dont want anything to be missed". You are a Fable hunter because the owner asked for Fable on exactly this.
Read, in this order, all under ${SCRATCH}: v2-qa-methodology.md (sections 5 to 9), qa-checklists/registers.md, ${s.checklists.join(', ')}, ${s.maps.join(', ')}. Then the code the map anchors (verify every anchor at HEAD of v2/qa: files moved this week).
Worker roles for this stream: ${s.roles}.
${s.key === 'onboarding' ? `THIS STREAM HAS NO CHECKLIST YET. First write ${SCRATCH}/qa-checklists/onboarding.md from the code at HEAD (lib/creator/onboarding-roadmap-shared.ts, onboarding-roadmap.ts, onboarding-step-video.ts, the creator routes under app/api/creator/onboarding-roadmap/**, components/creator/CreatorOnboardingRoadmapCard.tsx and CreatorStepVideo.tsx, the admin tab and adopt-course route, scripts/attach-onboarding-videos.mts, the migrations 20260904140000 and 20260905000000) in the same shape as qa-checklists/editing.md: the owner rulings (sequential, video gated on the server, cannot watch ahead, mandatory to the end but no watch-time tracking, MANUAL check-off for pre-existing accounts, one open row, credits step metered plans only, finances every plan, publish optional but its video required), then every transition and failure branch: SYSTEM vs MANUAL, the migration backfill on a production-shaped table, plan changes mid-roadmap (LITE loses credits and editing steps: what happens to a done step, to progress rows, to the current pointer), skipped steps and the watch-ahead doors, the video routes' refusals and idempotency, finish before the end, progress ping tampering, the lesson missing or its file gone, impersonation and view-as on every route, cross-tenant lesson ids, the admin adopt-course transaction, the attach script idempotency, nav lock for SYSTEM and never for MANUAL, the bounce loops between /roadmap, the layout guard and the dashboard redirect, the sidebar padlocks, reduced motion, 390 px. Then hunt it.` : ''}
${s.key === 'journey' ? `THIS STREAM IS THE JOURNEY: no checklist. Two personas at 390 px and at 1440 px in Playwright against your lane: a NEW creator (sign up through the real form in your lane, trial, then Pro through a forged Stripe webhook from the stub) who goes through the roadmap, creates a normal deal and a boosted deal, connects accounts (stubbed OAuth), plans and posts, sends a video to editing, sees the sheet handoff as "In progress", buys credits, cancels; and an EDITOR (sign up, onboarding gates, claim, deliver, revise, earnings, withdrawal request). Deliverable: ${SCRATCH}/qa-ledger/journey.md, screen by screen, what each screen SAYS and whether a stranger would understand it, every dead end, every reload-only recovery, every wrong number, with captures. Findings in the same format as the other streams.` : ''}
Method: black box (drive the app on your lane through Playwright and curl, the worker with explicit roles, the sweeps with injected clocks, the stubs with knobs; read what the user is told) AND white box (a failing test under __tests__/qa/${s.key}/** for every reproduced defect, reading the real modules). Cover every line of your checklist; the ledger says what you did with each. Think past the checklist too: races (two requests at once), retries, crashes between steps (kill the process), clock edges, DST, empty and maximal inputs, the second tenant, the impersonating admin, the cancelled subscriber, the legacy rows the seed carries (NULL publishJobId, NULL tokenExpiresAt, FREE users). Prefer depth on the delicate flows over breadth elsewhere. Stop only when the checklist is exhausted or you have used your lane for six hours, whichever first; say which.
`
const verifyBrief = (s, hunt) => `
## Verify: stream ${s.key} (adversarial, independent, fresh lane)
The hunter returned ${hunt.findings.length} findings, coverage ${JSON.stringify(hunt.coverage)}, ledger ${hunt.ledgerPath}. Read the ledger and the findings below, then, in YOUR OWN fresh lane database, reproduce EACH finding from its repro alone (never from the hunter's reasoning). Verdict per finding: confirmed (with your evidence), refuted (with the evidence: the repro does not do what is claimed), by-design (cite the ruling in registers.md), blocked (what stopped you). Re-rate severity by the rubric. Then the completeness pass: pick at least eight checklist lines the hunter marked PASS, weighted to the delicate ones, and re-run them yourself; anything that fails is a "missed" finding with its own repro. Also read the hunter's failing tests under __tests__/qa/${s.key}/**: does each fail for the reason stated, and would it pass once the defect is fixed (not for an unrelated reason)?
FINDINGS: ${JSON.stringify(hunt.findings).slice(0, 14000)}
BY DESIGN claimed: ${JSON.stringify(hunt.byDesign).slice(0, 2000)}
BLOCKED claimed: ${JSON.stringify(hunt.blocked).slice(0, 2000)}
You edit no product code and commit nothing. Return exactly the schema.
`

// slot pool: one lane (hunt then verify) per slot at a time
const free = SLOTS.slice(0, MAX_SLOTS)
const waiters = []
const acquire = () => new Promise((resolve) => { if (free.length) resolve(free.shift()); else waiters.push(resolve) })
const release = (slot) => { const w = waiters.shift(); if (w) w(slot); else free.push(slot) }

const runStream = async (s) => {
  const slot = await acquire()
  try {
    const lane = s.key
    phase('Hunt')
    // Owner, 2026-09-05 10:40 (usage nearly gone): Fable only where the money and the tenancy walls are; Opus elsewhere.
    const fableStreams = (args && Array.isArray(args.fableStreams)) ? args.fableStreams : STREAMS.map((x) => x.key)
    const hunterModel = fableStreams.includes(lane) ? 'fable' : 'opus'
    log(`${lane}: hunter model ${hunterModel}`)
    const hunt = await agent(RULES(slot, lane) + huntBrief(s), { label: `hunt:${lane}`, phase: 'Hunt', model: hunterModel, effort: 'high', schema: HUNT_SCHEMA })
    if (!hunt) return { stream: lane, hunt: null, verify: null, skipped: 'hunter returned nothing' }
    log(`${lane}: ${hunt.findings.length} findings, coverage ${hunt.coverage.pass}/${hunt.coverage.lines} pass, ${hunt.coverage.fail} fail`)
    // Owner, 2026-09-05: no second Fable agent per stream; verification runs outside this workflow through Codex and Grok (read-only).
    const verify = (args && args.fableVerify) ? await agent(RULES(slot, `${lane}-v`) + verifyBrief(s, hunt), { label: `verify:${lane}`, phase: 'Verify', model: 'fable', effort: 'medium', schema: VERIFY_SCHEMA }) : null
    return { stream: lane, hunt, verify }
  } finally {
    release(slot)
  }
}

// args.only = ["stream", ...] limits the run to those streams (the five delicate ones are done and
// recorded in scratchpad/qa-triage-wave1.json; re-running them would only burn credits).
const selected = (args && Array.isArray(args.only) && args.only.length) ? STREAMS.filter((s) => args.only.includes(s.key)) : STREAMS
log(`hunting ${selected.length} streams: ${selected.map((s) => s.key).join(', ')}`)
const results = await Promise.all(selected.map((s) => runStream(s)))
const confirmed = []
const refuted = []
const missed = []
for (const r of results) {
  if (!r || !r.hunt) continue
  const verdicts = (r.verify && r.verify.verdicts) || []
  for (const f of r.hunt.findings) {
    const v = verdicts.find((x) => x.id === f.id)
    if (!v) { confirmed.push({ ...f, stream: r.stream, verdict: 'unverified' }); continue }
    if (v.verdict === 'confirmed') confirmed.push({ ...f, stream: r.stream, severity: v.severity, evidence: v.evidence })
    else if (v.verdict === 'refuted') refuted.push({ id: f.id, stream: r.stream, evidence: v.evidence })
  }
  for (const m of ((r.verify && r.verify.missed) || [])) missed.push({ ...m, stream: r.stream })
}
log(`hunt done: ${confirmed.length} confirmed, ${refuted.length} refuted, ${missed.length} missed by hunters and found by verifiers`)
return { confirmed, refuted, missed, streams: results.map((r) => r && ({ stream: r.stream, coverage: r.hunt && r.hunt.coverage, ledger: r.hunt && r.hunt.ledgerPath, blocked: r.hunt && r.hunt.blocked, reconciler: r.hunt && r.hunt.reconciler, spotChecks: r.verify && r.verify.spotChecks })) }
