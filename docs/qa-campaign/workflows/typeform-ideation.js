export const meta = {
  name: 'typeform-ideation',
  description: 'Typeform: the owner numbers for find-ideas time (Pro halves it, Max quarters it), included credits only, and the missing label on the edit bar ask line; build, verify, one fix round',
  phases: [{ title: 'Build' }, { title: 'Verify' }, { title: 'Fix' }],
}
const CHECKOUT = '/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/v2-lite-editing-lock'
const SCRATCH = '/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/56ee4dfb-0d9f-4525-a850-67629ae463f7/scratchpad'
const RULES = `
## Ground rules
- Checkout: ${CHECKOUT} (branch v2/catchup). The owner's dev server serves it on http://localhost:3000 with hot reload and the owner is using it now: never restart, never "next build", keep every save compilable. Another lane is editing components/creator/**, lib/creator/**, components/discord/**: never touch those. Stage by explicit filename; never git add -A/-u/.; never stash, push, rebase or amend; unstage anything not yours; git checkout -- next-env.d.ts first.
- DATA SAFETY: never a purchase path, never S3 writes, never print secrets. The landing page is public: no sign-in.
- Captures: Playwright headless Chromium with args ["--use-gl=angle","--use-angle=swiftshader","--enable-webgl","--ignore-gpu-blocklist"], 1440x900 and 390x844; seed answers via localStorage the way ${SCRATCH}/typeform-round-3/*.mjs does. Read every capture. Scratch under ${SCRATCH}/typeform-ideation/.
- Tests: NODE_OPTIONS="--no-experimental-webstorage" npx vitest run components/pricing lib/landing/__tests__ lib/pricing/__tests__ lib/i18n/__tests__ __tests__/copy __tests__/design __tests__/flow-recommender-has-no-literals.guard.test.ts app/__tests__/landing-typeform.test.ts app/__tests__/landing-pricing-lite-tier.test.ts app/__tests__/landing-plan-cards-gated-by-typeform.test.tsx lib/__tests__/pricing-earnings.test.ts (scoped). Types: NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit. Read the summaries. Never weaken a test; tests that pin the old tie move to the ruling, said so in the commit body. No literals in the recommender (the guard); five locales with the ledger; no em dashes; no dollars near credits.
- Commit: plain summary line, body quoting the owner, ending with exactly:
Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MbBfs8rhqq9SK892n5GEsq
- No task tracker. Return exactly what the schema asks.
`
const BRIEF = `
## Lane: the owner's find-ideas numbers
Owner, 2026-09-05, verbatim: "For the pro it probably saves this: instead of, let's say, 10 minutes finding an idea, they could probably only spend 5 minutes. For max bring that number down to 2.5 minutes." And: "For the typeform credits just assume included credits."
Build: (1) lib/landing/earnings-flow.ts IDEATION_COVERED_SHARE becomes pro 0.5, max 0.75 (Lite stays 0), with the docblock quoting the ruling; the time bar's find-ideas segment on the With-{plan} row draws the covered share hollow with the tick and the remainder filled (the same treatment the edit segment got in round 3), with its minutes label reading the creator's own number halved or quartered; the videos-a-day model and the hero read the same constant (one source). (2) Credits stay the included-credits model: confirm nothing assumes top-ups beyond the "+pack" pill; if any copy says otherwise, fix it. (3) The polish owed from round 3: the dashed "ask" boundary on the edit segment gets its own small label anchored to the segment on a leader, the way the leg labels work ("135 asked" or the creator's number), so a reader learns what the line marks without a sentence. (4) Tests by name: Pro and Max now differ on find-ideas for every answer set with ideation minutes > 0; the tie line can only fire when ideation is 0 and edits tie.
Proof: captures at 1440 and 390 for sets A (5 a day, 10/10/15/10, 75 of 150 edited, 0 boosted, 2 deals) and B (30 a day, 5/20/40/10, all edited): the find-ideas segment shows the split on both plan rows with Max's hollow larger than Pro's; Pro and Max videos-a-day now differ; the ask label is present and not clipped; no overflow at 390; reduced motion clean cut; the numbers recomputed independently through the modules match the DOM. Scoped tests and tsc summaries pasted.
Ownership: components/pricing/**, lib/landing/earnings-flow.ts and tests, lib/pricing/**, the pricing keys in lib/i18n/en/landing/pricing.ts and four locales (ledger bump), the typeform tests under app/__tests__. Nothing else.
`
const SCHEMA = { type: 'object', properties: { commit: { type: 'string' }, files: { type: 'array', items: { type: 'string' } }, proof: { type: 'string' }, captures: { type: 'array', items: { type: 'string' } }, tests: { type: 'string' }, notes: { type: 'string' } }, required: ['commit', 'files', 'proof', 'captures', 'tests'] }
const VERDICT = { type: 'object', properties: { pass: { type: 'boolean' }, serious: { type: 'array', items: { type: 'string' } }, minor: { type: 'array', items: { type: 'string' } }, evidence: { type: 'string' } }, required: ['pass', 'serious', 'minor', 'evidence'] }
phase('Build')
const built = await agent(RULES + BRIEF, { label: 'build:typeform-ideation', phase: 'Build', model: 'opus', effort: 'high', schema: SCHEMA })
if (!built || !built.commit) return { built, skipped: 'no commit' }
phase('Verify')
const verdict = await agent(RULES + `
## Verify (adversarial, independent)
Builder committed ${built.commit}. Read git show, recompute through the modules (npx tsx) for sets A and B that Pro's find-ideas minutes are half the creator's number and Max's a quarter, that the videos-a-day figures follow (Pro != Max whenever ideation > 0), that the hero and the bar read one constant, take your own captures at 1440 and 390 and check the split segments, the ask label, no clipping, no overflow, reduced motion, five locales, ledger, no literals in the recommender, scoped tests and tsc green, no test weakened, only the lane's files touched. Builder claims: ${JSON.stringify(built.proof).slice(0, 2500)}
`, { label: 'verify:typeform-ideation', phase: 'Verify', model: 'opus', effort: 'medium', schema: VERDICT })
if (verdict && verdict.pass && !(verdict.serious || []).length) return { built, verdict }
phase('Fix')
const fixed = await agent(RULES + `## Fix round\nSERIOUS: ${JSON.stringify(verdict ? verdict.serious : ['no verdict'])}\nMinor: ${JSON.stringify(verdict ? verdict.minor : [])}\nEvidence: ${JSON.stringify(verdict ? verdict.evidence : '').slice(0, 2000)}\nFollow-up commit, same brief, same ownership.\n${BRIEF}`, { label: 'fix:typeform-ideation', phase: 'Fix', model: 'opus', effort: 'high', schema: SCHEMA })
return { built, verdict, fixed }
