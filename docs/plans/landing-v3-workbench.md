# Landing v3 — gauntlet loop workbench

The visible trail for the build loop. One row per round: what was built, what an
independent critic said when it compared the running page against the bar, and what
the next round targets.

**The bar:** [pear.no](https://pear.no). Concrete and inspectable, not "modern SaaS".
Teardown: `docs/inspo/pear-no-scroll-teardown.md`. Reference frames captured from the
real site live in the session scratchpad under `pear/frames/`.

**The brief:** `docs/plans/landing-v3-cinematic-brief.md` — 34 shots, locked decisions,
verbatim copy.

**The rules this loop runs by**
- A builder never grades its own work. The critic is a separate agent with fresh context.
- The critic looks at the **rendered page**, never at a summary or a builder's rationale.
- One gap per round. The single largest meaningful gap, not a list of nits.
- No fixed round count. Stop on a plateau, on budget, or when the owner says stop.
- Builders own disjoint files. Only the orchestrator edits `app/v3/page.tsx`.

**What a round costs:** roughly 400k–700k tokens (2–3 builders, one critic, one
production build). Worth saying out loud because this burns tokens by design.

---

## State

| Act | Shots | Status |
|---|---|---|
| Hero + dive | 1–5 | **Built.** One pinned WebGL stage, wave sim + scroll-scrubbed film |
| Feeds | 6 | Round 1 |
| Shark | 7–9 | **Blocked** — needs generated video, Higgsfield MCP disconnected |
| Descent, bedroom, laptop | 10–12 | **Blocked** — needs owner's footage |
| Light, Ideation | 13–14 | Round 1 |
| Submarine, floating features | 15–18 | Round 1 |
| Seabed laptop → white | 19 | Later |
| Story | 20–27 | **Built.** Placeholder imagery pending owner's stills |
| Convert | 31–34 | **Built.** Real pricing, real math |

---

## The two tracks

This loop runs until BOTH are done, not just the page.

**Track 1 — the redesign.** Shots 6–19, then critic rounds until quality plateaus.

**Track 2 — the Grok-era bug fixes.** Findings in `GROK-AUDIT-2026-08-25.md`. These
are production defects on `main`, so they are fixed in isolated worktrees off `main`
and land as their own PRs. They never touch the V2 design branch.

| Lane | Tickets | Status |
|---|---|---|
| Pay integrity | `34fc69a8` creator-writable viewCount inflates pay · `8f8d2c4b` backfill claims to stop pay-counting but pay never reads the flag · `ac0465e5` backfill day-math disagrees with the sync | In flight, worktree `/private/tmp/wt-pay` |
| Dedupe + roster | `36a88bc1` 24h same-caption merge DELETES real posts (15,017 pairs at risk vs 622 under the vetted 300s rule) · `384bf947` roster collapse hides a stale account from payout freshness | In flight, worktree `/private/tmp/wt-dedupe` |
| Freeze window | `dab2c1e3` three paths hardcode 14 days · `d0615eb0` missing posted_at un-freezes a frozen post | Queued |
| Metrics display | `70a37792` portfolio discards 3,968 likes / 705 comments, two disagreeing totals on one page · `975df9bd` two surfaces still print a fabricated 0 | Queued |

Queued lanes are held back deliberately: machine load hit 28 with six agents running,
and the full test suite is a single shared mutex. They dispatch as lanes free up.

## Rounds

### Round 1 — three scenes, in parallel

Built and wired into `/v3`. The page now runs **four** pinned WebGL stages
(`hero-dive`, `feeds`, `ideation`, `salvage`) across roughly 30 viewport-heights.

| Shot | Scene | Screens | What landed |
|---|---|---|---|
| 6 | `FeedsScene` | 5 | Three phones underwater, feeds scrubbing with scroll, a 5:00 clock draining to 0:00 and going red |
| 13–14 | `IdeationScene` | 6 | Sink through the ocean, a yellow light grows to a whiteout, then a card ribbon rides a sine wave with the copy beneath |
| 15–18 | `SalvageScene` | 9 | A submarine rises past at scale, then bottle, cereal box and tin can drift through at different depths, each carrying a feature |

Every builder found real defects in its own screenshots, which is the loop working:
the feeds scene was starting at the hero's ending depth and rendering as flat black
with phones floating in a void; the ideation whiteout was passing through grey and its
wave folded into a zigzag on mobile; the submarine was travelling stern-first with its
lamp pinned to screen centre instead of the hull.

Two builders verified through standalone bundles rather than the real Next route,
because machine load hit ~50 and single dev requests took minutes. Shaders and timings
are the shipping ones; their Tailwind markup was confirmed later in the production
build.

Critic verdict: **not taken.** The owner stopped the redesign before the round-1
critic finished, so no independent verdict exists for this round. Nothing here has
been judged against the bar.

### ⏸ STOPPED — 2026-08-26, owner's call

The redesign is paused, not abandoned. Everything is preserved and the resume point
is exact.

**Where it stands.** `/v3` builds and serves. Four pinned WebGL stages run end to end
(`hero-dive`, `feeds`, `ideation`, `salvage`) across ~30 viewport-heights, plus the
story act, the questionnaire, real pricing, nav and footer. Typecheck clean, full suite
green when last run.

**To resume:** re-dispatch the round-1 critic. Its brief is the one thing worth keeping
verbatim — fresh context, forbidden from reading planning docs or git history, judging
rendered pixels against the 17 captured pear.no frames, and required to name ONE
largest gap rather than a list.

**Still open when work resumes**
- Shots 7–12 and 19 are placeholders. Shot 7 (the shark) needs generated video and
  Higgsfield's MCP server is disconnected. Shots 11–12 need the owner's own filming;
  the shot list is ready at `docs/plans/landing-v3-capture-list.md`.
- Every image on the page is a labelled placeholder pending the owner's stills, and the
  six testimonials are one array away from real people.
- The droplet in `hero-dive` is procedural. The owner asked for a camera move around it,
  which needs generated video, not a shader.
- The salvage objects are procedural SVG — placeholder-convincing, not photoreal.
- Two scenes were verified in standalone bundles rather than the real route, because
  machine load hit ~50. Their shaders and timings ship as verified; their markup was
  only confirmed later in the production build.
