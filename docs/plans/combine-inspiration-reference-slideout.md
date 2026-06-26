# Combine the Inspiration + Reference-Video sections into one slideout (#4)

## Goal (owner's words)
> "Rethink the inspiration post section and the reference videos section. Combine
> these things into one slide out. I should be able to click on an inspiration
> video and then attach it as a reference video."

Today the planner slideout (`components/posts/PlannerSlideout.tsx`, ~3587 lines)
renders **two separate** inspiration surfaces:

1. **`InspirationSection`** (`components/campaigns/InspirationSection.tsx`, line ~2788)
   — the campaign's OWN scraped competitor sources. The creator adds IG/TikTok
   usernames; we scrape their videos (`/api/campaigns/[id]/inspiration`) and show
   caption + views/likes + transcript. Action today: **"Use Transcript"** only
   (passes transcript text up to fill the script field). CANNOT attach as reference.

2. **`InspirationPickerPanel`** (`components/posts/InspirationPickerPanel.tsx`)
   — the reference-video CATALOGUE picker, opened via the separate
   `referencePickerOpen` button. Pulls `TrendVideo` + `PublicCreatorVideo` via
   `lib/inspiration/videos-list.ts`, has tabs (all/trend/public_creator), a
   paste-a-link input (`ReferenceFromUrlInput`), now shows view/like metrics
   (#3, merged), and on click → preview card → **Attach as reference** (PATCH
   `/api/posts/[id]/reference-video`) **OR Use transcript**.

So the reference picker ALREADY does "click a video → attach-or-transcribe". The
gap the owner wants closed: the **campaign scraped inspiration videos** (surface #1)
are browse-only for transcripts and live in a *different* block; you can't attach
one as a reference, and the two surfaces are visually/again separate.

## Key technical facts (verified)
- `ReferenceVideoType` is a **Prisma enum** = `TREND_VIDEO | PUBLIC_CREATOR_VIDEO`
  (`prisma/schema.prisma:570`). The reference catalogue is exactly these two models.
- The campaign inspiration videos are a **different model** (scraped
  `InspirationSource` → `InspirationVideo`), served by `/api/campaigns/[id]/inspiration`.
  Each has a real `postUrl` (TikTok/IG permalink) + `transcript`.
- **`/api/posts/[id]/reference-video/from-url`** already accepts ANY TikTok/IG/YT
  URL, "validates the URL, reuses an existing library row when possible, or creates
  one", and returns `{ referenceVideoType (one of the two enum values),
  referenceVideoId, referenceVideoSnapshot }`. `ReferenceFromUrlInput` uses it.
- => **Attaching a campaign inspiration video as a reference = POST its `postUrl`
  to `from-url`.** No new enum value, no migration, reuses the battle-tested path.

## Chosen approach (lowest-risk, matches intent)
**One unified panel; the campaign inspiration videos become attachable via `from-url`.**

Make `InspirationPickerPanel` the single "Inspiration & References" slideout and
fold the campaign's scraped inspiration videos into it as an additional **source
tab** ("From this campaign"), alongside the existing trend/public_creator catalogue
and the paste-a-link input. Every video — catalogue OR campaign-scraped — uses the
SAME click → preview → **Attach as reference** / **Use transcript** flow.

- Catalogue videos attach via the existing PATCH `/reference-video` (type+id).
- Campaign-scraped videos attach via POST `/reference-video/from-url` with `postUrl`
  (returns a real enum-typed reference + snapshot; the chip renders identically).
- Remove the now-redundant standalone `InspirationSection` block from the slideout
  AND the separate `referencePickerOpen` entry button — there is now one entry point.
  (Keep `InspirationSection`'s add-source / scrape-status UX by lifting it into the
  campaign tab of the unified panel, OR keep a slim "manage sources" affordance — to
  be decided in refine; do not lose the ability to ADD a scraped source.)

### Why not a 3rd enum value (`INSPIRATION_VIDEO`)?
It would force a Prisma enum migration + plumb a new type through the attach route,
snapshot decoder, viewer, and retry/copy paths — high blast radius on a heavily-QA'd
reference system — for zero user-visible benefit over reusing `from-url`. Rejected.

## Work breakdown (disjoint file groups for parallel forks)
**Group A — unified panel (the bulk):** `components/posts/InspirationPickerPanel.tsx`
- Add a "From this campaign" tab/source: takes `campaignId`; fetches
  `/api/campaigns/[id]/inspiration`; normalises scraped videos into the same
  `ReferenceVideoCard`-ish shape the grid renders (thumbnail, caption, views, likes,
  postedAt, transcript, `postUrl`).
- Preview card for a campaign video offers **Attach as reference** (→ from-url with
  `postUrl`; show pending; on success emit the same `onAttached`/`onPending`) and
  **Use transcript** (→ existing transcript callback).
- Keep tabs working with the existing keyset pagination for catalogue sources; the
  campaign source paginates via its own endpoint (PAGE_SIZE like InspirationSection).
- Empty/loading/scrape-pending/scrape-error states for the campaign tab (reuse
  InspirationSection's polling-while-scraping logic).

**Group B — slideout wiring:** `components/posts/PlannerSlideout.tsx`
- Replace the two blocks (InspirationSection @2788 + the referencePicker button(s) @2061/2906)
  with ONE "Inspiration & References" entry that opens the unified panel, passing
  `campaignId`, `postId`, `onUseTranscript`, and the attach callbacks.
- Preserve the existing reference chip / viewer / unlink behaviour and the
  blank-draft hydration (do not regress #483 autosave or #3 metrics).
- Pro-gating stays (the panel already enforces it for attach).

**Group C — supporting lib (if needed):** a small `lib/inspiration/campaign-videos.ts`
normaliser + types for the campaign-scraped source, kept pure (no client import) so
it is unit-testable in the /tmp mirror. Reuse `formatReferenceMetric` from #3.

## Tests (extensive — unit + stress + edge)
- **Unit:** the campaign-video normaliser (maps InspirationVideo → card; views/likes
  via `formatReferenceMetric`; null/missing thumbnail/transcript/postUrl handled);
  attach-as-reference builds the correct from-url request body; tab/source switching
  resets pagination & preview.
- **Stress:** 500+ campaign videos paginate without dupes/gaps (mirror the existing
  videos-list keyset dedupe test); rapid tab switching doesn't leak a stale fetch into
  the wrong tab (abort/guard); rapid attach clicks don't double-POST (pending guard).
- **Edge:** campaign with no sources / a source mid-scrape / a scrape error; a video
  with no `postUrl` (hide Attach, keep transcript); from-url 402 Pro-gate → friendly
  error, no chip; from-url failure → no chip, no false "attached"; attaching a campaign
  video that resolves to an ALREADY-attached library row (idempotent chip); transcript
  use still fills the script and survives slideout close (no #483 regression).

## Risks / watch-outs
- Don't regress #483 (slideout autosave on close) or #3 (metrics on tiles) or the
  reference chip hydration (codex HIGH-2) — Group B touches the same file region.
- The campaign tab must be a no-op when there is no `campaignId` (new/blank post) —
  exactly like InspirationSection's `if (!campaignId) return;` guard. No `//inspiration` fetch.
- Keep the heavy panel behind the existing `dynamic()` import (no SSR bloat).
- tsc strict; no client-only import leaking into a lib that a server route pulls.

## Open questions for Codex refine
1. Fold the **add-source** UI into the campaign tab, or keep a slim "Manage sources"
   link that opens the old InspirationSection in a sub-view? (Don't lose add-source.)
2. One merged, infinitely-scrolling feed across all sources vs. explicit tabs
   (campaign / trend / creator / paste-link)? Tabs are simpler + lower-risk; confirm.
3. Should "Use transcript" remain on catalogue videos too, or only campaign videos?
   (Today the picker already transcribes catalogue videos — keep parity.)
