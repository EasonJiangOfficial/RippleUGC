# SCREENSHOT FINDINGS — main @ 6c14d8f1, captured 2026-08-08 (local render, real data)

Render stack: OrbStack + ripple-local-pg17 (161 users / 448 accounts / 20k posts / 318 campaigns).
28 screenshots, 7 surfaces x 2 themes x 2 viewports. **0 pageerrors, 0 horizontal overflow at 390px,
both themes confirmed switching via html.class.** Files: /tmp/shots, /tmp/shots2, /tmp/shots3.

## REGRESSIONS FOUND (tests could not catch these — they are visual/structural)

### F1. Brand roster renders "Invite creators" TWICE  [visual bug, brand only]
Heading order on /brand/creators:
    H1 Your creators
    H2 Invite creators     <- BrandSectionHeading (eyebrow "GROW")
    H2 Invite creators     <- OrgInviteCreatorsCard's own internal <h2>
    H2 Invites
    H2 Creator performance
The shared card grew its own heading when it was extracted (PR #1267), but the brand page still
wraps it in a section heading with the SAME words. Community does not wrap it, so community reads
correctly. FIX: drop one of them — either stop wrapping on brand, or let the page own the heading
and the card render headless.

### F2. Community roster is MISSING the KPI row and the section heading  [parity gap]
/brand/creators renders 4 KPI cards (Total Creators 15 / Total Videos 880 / Total Views 15.7M /
Total Paid $0) and a "Creator performance" section heading.
/community/creators renders NEITHER — it jumps straight from the H1 to the invite card.
Owner rule is that shared features look the same. Community should get the same KPI band
(money-free: Members / Videos / Views, no Total Paid) and the same section heading.
This was listed as finding (b) in the original lane-D brief and was NOT completed.

## VERIFIED GOOD
- Opportunities redesign (#1268) renders exactly as specified: title + kind badge + 2-line
  description + compensation ("30$ per video") + a "Details" disclosure + Applications drawer.
  Leader board layout is clean in dark theme.
- Invite card is always-open with Code / Copy / Regenerate / Invite Link / email + the
  "Invites expire in 7 days" line, on BOTH lenses. The #1267 unification looks right.
- Sidebar nav parity holds visually: identical labels/icons/order, community adds
  Opportunities + Leaderboard, brand adds Creator Payments.
- No horizontal overflow at 390px on any of the 7 surfaces, either theme.

## NOT A BUG (local-env artefact)
Sidebar org logo renders as a broken image ("Brand" alt text) because MEDIA_CDN_URL / S3 vars are
absent from the LOCAL env. Production has them. Ignore.

## COULD NOT VERIFY
document.body.scrollHeight is 900 on both roster pages -> the app scrolls an inner container, not
the body, so my programmatic scroll did not reach the roster cards themselves. The brand card-grid
conversion (table -> cards, the single biggest visual change in #1267) is therefore STILL UNSEEN
below the fold. Needs a targeted scroll-container capture.
