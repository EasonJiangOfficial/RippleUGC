# RippleUGC — session state (autonomous run), 2026-08-08

## SHIPPED TO PRODUCTION — main c7ee5772 -> 6c14d8f1, gate 2093 files / 26199 tests
| PR | What |
|---|---|
| #1261 | alerts parity: community creator alert deep-links; shared messaging card (Discord-only on community) |
| #1262 | creator-detail parity: shared member-ops card, View-as readOnly threaded, 6 forked routes -> 1 module |
| #1263 | dashboard parity: overview tile/skeleton drift; leaderboard click affordances |
| #1264 | PERF: format-discovery neighbour search in Postgres — 37 GB temp spill -> 0 |
| #1265 | leaderboard: avatar visuals removed (incl. campaign board) |
| #1266 | student view: peer analytics withheld SERVER-SIDE; To-Dos/Weekly Goals hidden behind one switch |
| #1267 | creators: one roster payload + ONE roster component; invite rotation = team on both lenses |
| #1268 | opportunities: card collapsed to name/desc/compensation, detail behind click, Apply -> form |

Every merge: forward-merged origin/main first, full bare gate, PR, squash-merge, then re-gated main.

## OWNER ACTION REQUIRED
1. **Apply the ivfflat index by hand** — `prisma/manual/20260803000000_public_creator_video_embedding_ivfflat.sql`.
   NOT applied. Deliberately OUTSIDE prisma/migrations/ (build runs `prisma migrate deploy`; the file
   pairs CREATE INDEX CONCURRENTLY with a DO guard => multi-statement => transactional => 25001 =>
   P3009 blocks all later deploys). PublicCreatorVideo has 17,108 embeddings and NO vector index.
2. **Raise `work_mem`** in Supabase (currently 2184 kB). Not fixable from the repo. This is why
   344,024 temp files / 1,502 GB accumulated. #1264 removed the largest single writer (37 GB of the
   41 GB attributed in the pg_stat_statements window), NOT the whole 1.5 TB.
3. **SCREENSHOTS — nothing in any of the 8 PRs has been seen rendered.** No .env.local, no dev
   server. Biggest visual risk: /brand/creators is now a CARD GRID, not a table (#1267).

## OPEN DECISION
- `email` is a key on the roster payload but left **null on community** (existing "never PII" product
  decision; leaders use /info). Fill it or keep it?

## NOT STARTED
- **Resources gap**: students cannot reach Resources AT ALL. All five /api/org/resources* routes are
  requireOrgLeader; app/api/community/member/ has no resources endpoint; CommunityMemberTabs has no
  Resources tab. A leader can build a library no student can open.
- **V2 theme bug** (ROOT-CAUSED, worktree `.claude/worktrees/v2-theme` ready on fix/v2-org-theme-tokens):
  lib/brand-theme.ts overrides only --color-primary*; the V2 language added --link / --accent-fill*
  in globals.css which it does NOT override, so org custom colours are ignored and everything stays
  Klein blue. 43 files use var(--link), 30 use accent-fill. Fix must RECOMPUTE CONTRAST (spec ships
  measured ratios; dark mode deliberately lifts the link colour). brand-theme.ts already solves this
  for --color-primary-foreground — reuse it.
- **V2 catch-up**: forward-merge origin/main into feat/ripple-v2-hyper-credits. NEVER push V2.
- `CreatorWorkspaceHub` still shows the creator's own todos/weekly-goals tabs (flagged, one filter).
- `components/ui/Modal` traps no focus — background stays tabbable. Pre-existing, global blast radius.

## PROCESS LESSONS (cost real time this session)
- **I ran two mutating agents in one worktree** (lane-d-converge + lane-d-resume3 in parity-lane-d).
  The second detected it via `ps aux` + HEAD moving and stopped. Near-miss: it had reverted a guard
  for mutation-testing while the other agent could have gated. ALWAYS check `rlm.list_subagents()`
  status before respawning into an existing worktree; "completed without sending a reply" does NOT
  mean the worktree is free.
- Codex reviews caught real bugs on 4 of 6 lanes (wrong-org Slack, a guard that could not fail,
  client gate looser than server, wrong env var in a prod runbook). Worth the cost every time.
- The parity-framed review prompt produced a FALSE BLOCKER on the perf lane. Use
  REVIEW_PROMPT_GENERIC for non-parity branches.
- New worktree recipe: `git worktree add -b <br> <path> origin/main` then
  `cp -c -R node_modules <path>/node_modules` (APFS clone, ~10s vs a full npm install).
