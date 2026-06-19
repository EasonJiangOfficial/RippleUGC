# Video Feedback ("Brain Score") — Sapient integration plan

Owner request: a video feedback page that scores a video on **virality,
engagement, conversion rate, buying intent and predicted view range**, using
the Sapient brain-response API, calibrated against videos already scraped by
the platform. Plus the **brain-scan (fMRI) UI**.

## 1. API facts (researched 2026-06-12, api.thesapientcompany.com)

- `POST /api/v1/scans` submits content; `GET /api/v1/scans/{id}` retrieves.
  Bearer auth with an `sk_live_…` key. `webhook_url` supported for completion
  callbacks. Public asset URL required for video (signed URLs work while
  valid).
- Models: **Mary** $0.50/scan (video, audio, voice, narrative AND text — the
  generalist) and **Qualia** $1.00/scan (video specialist, no text; best for
  comparing visually distinct creatives). First $5.00/month free. Identical
  output shapes.
- **7 lenses**, each 0–100 per second (50 = neutral): `attention`,
  `purchase_intent`, `manipulation`, `emotion`, `cognitive_effort`, `memory`,
  `surprise`. Default lens trio: attention, purchase_intent, manipulation.
- Completed scan: `overall_score` (0–100) + letter `grade`, per-second
  `timeline` (scores, optional `benchmark` percentiles vs their corpus,
  plain-language `reasons`, optional `raw` 7-network activations), `moments`
  (attention/lens peaks + drops with second, delta, z, reason, matched
  transcript line), `summary`, and `fmri_url` — a **signed 1-hour** link to
  the brain visualization (re-fetch via get-scan when the user opens it).
  `options`: `include_reasons` (default true), `include_benchmark` (default
  true), `include_raw` (default false), `include_fmri` (default false).
- Sapient MCP server is installed locally (`sapient` in `claude mcp list`,
  v0.2.0; tools: `list_lenses`, `run_scan`, `get_scan`, `my_history`,
  `my_intelligence`) — useful for ops/ad-hoc scans. Production uses a
  server-side REST client. NOTE: the configured key is the placeholder
  `sk_live_YOUR_KEY` (verified 401) — swap in the real key.

## 2. Ripple scores: mapping the 5 owner metrics onto the 7 lenses

| Ripple metric | Source | Notes |
|---|---|---|
| Buying intent | `purchase_intent` average | direct |
| Engagement | `attention` average, blended with `emotion` | attention-weighted |
| Virality | **OUR fitted algorithm** over the lens vector | owner: "make an algorithm that calculates that based on the back-tested videos" — weights/shape come from the calibration fit, NOT a hand-picked composite |
| Conversion rate | `purchase_intent` discounted by high `manipulation` | coercive-feel suppresses trust/conversion |
| View range | **OUR fitted algorithm** (calibration below) + Sapient benchmark percentile as a secondary signal | shown as a range, not a number |

Owner directive: virality + view range are DATA-FITTED from the backtest;
buying intent / engagement / conversion may start as lens mappings but get
re-weighted against the same data once it exists.

All mapping lives in a pure, versioned module (`lib/sapient/scores.ts`) with
heavy unit tests; weights and bucket tables are data (JSON), not code.

## 3. View-range methodology (the calibration dataset)

**Key confound: absolute views depend on account size.** A 50k-follower
account's "good" is a 5M account's "bad". So we predict the
**performance multiple** = `video views / creator's median views`, then
translate the multiple into an absolute range using the *requesting*
account's own median views.

1. **Dataset audit** (needs prod read approval): count `PublicCreatorVideo`
   rows with a live `mediaUrl` (direct video CDN URL — the scrape pipeline
   stores it for transcription) + `viewCount`; same for `TrendVideo`. These
   tables also carry transcript/hook/format — useful covariates later.
2. **Stratified sample** across performance-multiple buckets
   (`<0.5×, 0.5–1×, 1–3×, 3–10×, >10×` of creator median) × platform.
   Target **150–300 videos** → **$75–150** in Mary scans (one-time).
3. **Scan** each with Mary, all 7 lenses, `include_benchmark: true`.
   GOTCHA: IG/TikTok CDN URLs expire — re-resolve `mediaUrl` immediately
   before submitting (existing re-scrape infra), or scan fresh scrapes.
4. **Fit**: start simple — per-bucket lens-score distributions and a
   nearest-quantile lookup (given this video's lens vector, which multiple
   bucket do its nearest calibration neighbors live in?). Upgrade to ordinal
   regression once >500 scans exist.
5. **Validate**: 20% holdout; report Spearman correlation + bucket hit-rate;
   fit the virality composite weights on the same data. If correlation is
   weak, ship scores WITHOUT a view-range claim (honest fallback) and keep
   collecting.
6. Store `calibrationVersion` on every prediction; refresh as data grows.

## 4. Architecture

- **Prisma** `SapientScan`: `id`, `scanId` (unique), `userId`, `model`,
  `lenses[]`, `status` (QUEUED|RUNNING|COMPLETE|FAILED), `overallScore`,
  `grade`, `durationSec`, `timeline Json`, `moments Json`, `summary`,
  `benchmark Json`, derived `viralityScore/engagementScore/conversionScore/
  buyIntentScore`, `viewRangeLow/High`, `calibrationVersion`, `costCents`,
  `source` (UPLOAD|PLATFORM_POST|PUBLIC_CREATOR_VIDEO|TREND_VIDEO|URL) +
  `sourceId`, `videoUrl`, timestamps. fMRI: store availability only — the
  URL is signed/1-hour; re-fetch on view.
- **lib/sapient/client.ts** — REST client; `SAPIENT_API_KEY` from env
  (validated at startup where used; never logged); zod-validated responses.
- **Completion**: `POST /api/webhooks/sapient` (verify by scan_id lookup +
  re-fetch from API — never trust the webhook body alone) + a worker
  poll-sweep fallback for missed webhooks (Railway worker; never import
  worker code into Next).
- **Budget guard**: mirror the looter2 budget module — monthly scan cap per
  plan + global env kill-switch; admin alert at 80%.
- **Calibration runner**: admin-triggered script (budget-capped, resumable,
  idempotent per video) — NOT a public route.

## 5. UI — `/feedback` (creator side)

OWNER DIRECTIVE (verbatim intent): "user-facing… very actionable. Use this
information, interpret it, and give a user a concrete thing to improve their
videos… Just showing all these raw metrics to the user will not be that
helpful." The page leads with INSIGHTS; raw data is the supporting layer.

- **Input**: pick one of your uploaded/posted videos (S3/Supabase presigned
  GET URL = the public asset URL) or paste a public URL.
- **Insights first (the headline section)**: an interpretation layer that
  converts the scan into 3-5 concrete, prioritized actions tied to
  timestamps, e.g. "Your hook loses 40% of attention by 0:03 — open with the
  payoff, not the setup", "Buy-intent peaks at 0:41 when the product is
  on screen — move it earlier", "High cognitive effort 0:10-0:20 — simplify
  the voiceover". Source: Sapient `moments` + `reasons` + per-second curves,
  composed by a rule layer (deterministic, testable: hook-decay, dead-zone,
  peak-placement, manipulation-hot, memory-cliff detectors) with an LLM pass
  ONLY for phrasing/summarizing, never for inventing numbers.
- **Score cards**: Virality, Engagement, Conversion, Buying Intent (our
  fitted scores) + grade + predicted view-range band ("typical for accounts
  your size").
- **Per-second breakdown of EVERY metric** (owner ask): a timeline chart
  with a metric switcher (all 7 lenses + our derived metrics), moments
  marked on the curve, scrubbing synced to a video preview where possible.
- **Brain graphics** (owner ask): a ROTATABLE 3D brain (react-three-fiber,
  one shared brain mesh) colored region-by-region from `include_raw`'s
  7-network activations, animated over the timeline; plus Sapient-style
  chart aesthetics like their site. The signed `fmri_url` artifact is the
  reference (re-fetch on open — 1-hour expiry; pilot scan determines
  whether we embed it directly or only build our own).
- **Async UX**: scans take minutes — submit → progress state → notification
  on completion (existing notification system); history list of past scans.
- Design per `docs/DESIGN_SYSTEM.md`; empty/error/loading states first-class.

## 6. Gating + unit economics

- Suggest **MAX-only at launch** (matches the Research-agent precedent),
  e.g. 10 scans/month; ADMIN unlimited; FREE/PRO see the gated teaser +
  upgrade CTA. 10 × $0.50 = $5/mo COGS per heavy MAX user at $49/mo — fine.
- Update `docs/maps/plan-gating.md` + `lib/plan-features.ts` when built.

## 7. Phases

0. USER: real `SAPIENT_API_KEY` into Vercel + Railway + `.env.local` (+ fix
   the MCP placeholder); approve the prod dataset audit + calibration budget;
   pick the gating tier.
1. Schema + client + webhook + worker sweep + budget guard (+ tests).
2. Calibration run + `scores.ts` + validation report (decide whether the
   view-range claim ships v1).
3. UI page + components + gating (+ tests, Codex consult).
4. E2E pass, plan-gating doc update, ship.

Open decisions for the owner: calibration budget ($75–150 suggested),
gating tier (MAX 10/mo suggested), and whether v1 ships view-range claims
before validation passes.
