/**
 * Hardcoded-palette guard — Ripple V2.1 (Signal · Grid · Klein).
 *
 * Owner, 2026-08-04: "theres places in the ui where colors are inconstant."
 * The spec (docs/design/ripple-v2-visual-spec.md) was not the problem;
 * ADOPTION was. The 25-agent redesign covered PAGES and missed everything that
 * renders INSTEAD of a page — error boundaries, gates, interstitials — which is
 * precisely where the drift was visible. The screenshotted example was
 * app/error.tsx: a `bg-blue-600` "Try Again" (the pre-V2 palette) sitting next
 * to a correctly-outlined secondary, a half-migrated pair.
 *
 * This scan is what stops that from recurring. It walks every source file under
 * app/ and components/ and flags raw Tailwind palette classes — `bg-blue-600`,
 * `text-gray-500`, `border-amber-500/40` and friends — which by definition
 * cannot respond to the theme, because the V2.1 tokens are what flip between
 * Day and Night. The replacements are the tokens in app/globals.css:
 *
 *   --color-primary / --color-primary-hover   accent, links, focus, selection
 *   --color-danger / --color-success / --color-warning        status
 *   --glass-text / --glass-text-muted / --glass-text-dim      type
 *      (via the .text-themed / .text-themed-muted / .text-themed-dim utilities)
 *   --hairline / --border-strong              decorative vs load-bearing edges
 *   --surface / --elevated / --loud           surfaces
 *   --sel / --link / --focus                  selection, links, focus ring
 *
 * Tailwind cannot apply a slash-alpha to a `var()` colour, so a tinted token is
 * written with color-mix — the idiom this repo already uses:
 *   bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]
 *
 * ── THE ALLOWLIST IS A CEILING, NEVER A FLOOR ─────────────────────────────
 * Every entry below is a file this sweep did NOT convert, and every one is a
 * debt, not a decision. Entries come OFF as surfaces migrate; an entry may
 * never be ADDED to make a red test green. A new offender is a bug in the new
 * code, not a gap in this list. The "no stale entry" test at the bottom
 * enforces the one-way ratchet: the moment a file stops offending, its entry
 * must be deleted or the suite goes red.
 *
 * Modelled on app/__tests__/boot-path-ripple-loader.test.tsx, including its two
 * hard-won guards: a >500-file precondition so the walker can never pass
 * vacuously, and comment-stripping before matching — a docblock naming a banned
 * class is documentation, not a violation, and that guard shipped with exactly
 * that bug (it punished the files explaining the rule they were obeying).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

const SCAN_ROOTS = ["app", "components"];
const REPO_ROOT = path.resolve(process.cwd());

const PALETTE = [
  "slate", "gray", "zinc", "neutral", "stone", "red", "orange", "amber",
  "yellow", "lime", "green", "emerald", "teal", "cyan", "sky", "blue",
  "indigo", "violet", "purple", "fuchsia", "pink", "rose",
].join("|");

const PROPERTY = [
  "bg", "text", "border", "ring", "ring-offset", "from", "via", "to", "fill",
  "stroke", "divide", "placeholder", "decoration", "outline", "shadow",
  "accent", "caret",
].join("|");

/**
 * `white` and `black` carry no numeric step, so they need their own alternation
 * — and their absence was a hole exactly the shape of the bug this file exists
 * to catch. The ENTIRE `text-white` / `bg-white/N` / `border-white/N` family was
 * invisible to this scan, which is why the severity-1 contrast sweep (2026-08)
 * found a Bio textarea painted `border-white/10 bg-white/5` on a #FFFFFF card —
 * a field with no fill, no border and no focus ring, measured 1.00:1, literally
 * not there — an inbox tab pill at 1.00:1 against the page, and a leaderboard
 * rank chip labelled `text-white` on amber-400 at 1.67:1 in BOTH themes. Not
 * one of them tripped anything.
 *
 * Matched with an optional `/NN` alpha, because `bg-white/5` is the common
 * form, and with a trailing guard so `bg-white-ish` cannot false-positive.
 */
const WHITE_BLACK = `(?:${PROPERTY})-(?:white|black)(?:\\/\\d{1,3})?(?![\\w-])`;

/** e.g. `bg-blue-600`, `text-gray-500`, `border-amber-500/40`, `text-white`. */
const HARDCODED_PALETTE = new RegExp(
  `\\b(?:${PROPERTY})-(?:${PALETTE})-(?:50|\\d{3})\\b|\\b${WHITE_BLACK}`,
);

/**
 * ONE exemption, and it is not a concession: `bg-black/5 dark:bg-white/5` (and
 * its border/divide/ring siblings) is the CORRECT theme idiom, not debt.
 * `tailwind.config.ts` sets `darkMode: "class"`, so the `dark:` variant keys
 * off the very same `.dark` class on `<html>` that the tokens flip on — the
 * pair re-themes exactly like a token would. The 2026-08 audit walked this
 * family across the repo and cleared every one of ~150 occurrences.
 *
 * Recognised per LINE (both halves are always written together in one class
 * string), so an UNPAIRED `bg-white/5` on the same file still fails — which is
 * precisely the Bio-textarea bug that started this.
 */
// `dark:` may sit anywhere in a variant chain (`dark:hover:bg-white/5`), so the
// pattern allows arbitrary variants on either side of it.
const DARK_HALF = `\\bdark:(?:[\\w-]+:)*${WHITE_BLACK}`;
const PAIRED_THEME_IDIOM = new RegExp(`\\b${WHITE_BLACK}`);
const DARK_VARIANT_WHITE_BLACK = new RegExp(DARK_HALF);

function isPairedThemeIdiomLine(line: string): boolean {
  if (!DARK_VARIANT_WHITE_BLACK.test(line)) return false;
  // Strip the dark: half, then require a light half to still be there.
  const light = line.replace(new RegExp(DARK_HALF, "g"), "");
  return PAIRED_THEME_IDIOM.test(light);
}

/**
 * Files this sweep deliberately left on raw palette classes. Grouped by WHY,
 * because "why" is what tells the next person whether they may delete the entry.
 *
 * Nothing here is blessed. See the ceiling note in the file docblock.
 */
const NOT_YET_CONVERTED = [
  // ── 40 ENTRIES CAME OFF HERE ON 2026-08-26 ────────────────────────────
  // The catch-up merge brought production's version of these files, and none
  // of them offends any more, so the ratchet's stale-entry case (below) took
  // them out. The list only ever shrinks; nothing was added to it.
  // ── Owned by another unit of the V2.1 redesign, mid-flight ──────────────
  // components/ui/** was reserved for a different unit while this sweep ran;
  // editing it here would have clobbered in-flight work. These are the single
  // biggest remaining cluster (~136 hits) and the highest-leverage next target,
  // since every one is a shared primitive with hundreds of consumers.
  "components/ui/Toggle.tsx",
  // `components/credits/CreditBalanceCard.tsx` also CAME OFF (2026-08-26,
  // the creator-page sweep): its `bg-blue-500/15` / `amber-500` plates are
  // color-mix of --color-primary / --color-warning now. Two sweeps landed
  // in the same hour and each removed a different entry; both removals
  // stand, because this list may only ever shrink.
  // `app/admin/plan-cycle.ts` CAME OFF this list (2026-08-26, the admin design
  // sweep). Its four plan badges were `bg-red-500/20 text-red-300` and
  // siblings — a 300-step ink chosen for a dark page, so in Day every badge
  // was a pale label on a pale tint. All four are the semantic tokens now
  // (danger / primary / warning / success) in the color-mix tinted form, so
  // they re-theme and they match the hue the rest of the product spends on
  // that meaning. The ratchet only turns one way.

  // ── Solid `bg-` fills whose label colour is a contrast decision ─────────
  // A tinted background (alpha ≤ 25%) is a safe mechanical rename; a SOLID
  // fill is half of a pair with whatever label sits on it. The blocker is a
  // missing token: --accent-fill is fixed Klein in both themes, but there is
  // no --accent-fill-hover, and --color-primary-hover lifts to #96ABFF in
  // Night — hovering a white-labelled Klein button would make it unreadable.
  // Converting these needs a globals.css token first, then one pass.
  "app/campaigns/new/page.tsx",
  // `components/brand/EscrowAutoTopupCard.tsx` CAME OFF this list (2026-08,
  // the severity-1 contrast sweep). Its only offenders were the `bg-blue-600`
  // track and the `bg-white` thumb of a PRIVATE toggle re-implementation whose
  // OFF state measured 1.25:1 against the card and 1.14:1 knob-on-track — a
  // brand could not see that auto-top-up existed. It renders the shared
  // `components/ui/Toggle` now, which carries the ring that gives the off state
  // an edge. The ratchet only turns one way.
  "components/campaigns/InspirationCard.tsx",
  "components/campaigns/ManualMatchPanel.tsx",
  "components/campaigns/PayStructureForm.tsx",
  "components/campaigns/wizard/CreateWizardChrome.tsx",
  "components/community/RoadmapJourneyTrack.tsx",
  "components/inspiration/CitationCard.tsx",
  // `components/inspiration/InspirationCreatorsPage.tsx` CAME OFF this list
  // (2026-08, the PRO/MAX feature-parity lane). Its only offender was the
  // `bg-blue-500` accent dot inside `ResearchAgentMaxGate` — the locked
  // "Research agent is a Max feature" plate — and that whole component was
  // deleted when PRO gained the research agent. The ratchet only shrinks, so
  // the entry had to go with it or the stale-entry assertion would fire.
  "components/leaderboard/CreatorLeaderboard.tsx",
  // `components/leaderboard/RankedCreatorRows.tsx` CAME OFF this list
  // (2026-08, the student/team leaderboard parity lane). Its ONLY offender was
  // the rank chip's `border-amber-400 bg-amber-400 text-white`, and that chip
  // moved into `components/leaderboard/shared.tsx` as the single shared
  // `RankBadge` when the creator-facing member view's forked emoji-medal copy
  // was deleted. The shared one is on `--color-warning`, so it re-themes.
  // NOTE the sibling above is still here on purpose: the Top-5 CARD view keeps
  // its amber, and its guard (identity-visuals.test.tsx) actively ASSERTS
  // `border-amber-400`/`ring-amber-400` on card #1 — converting it means
  // inverting that guard, which is a separate lane.
  "components/notifications/NotificationInbox.tsx",
  // `components/org/ProgressLogFreshnessChip.tsx` CAME OFF this list (2026-08,
  // the token-cleanup lane). Its only offender was the `bg-emerald-500`
  // "Logged today" dot, and the file's OTHER state was already on
  // `--color-warning`, so half of one four-line component was converted and
  // half was not. It is `--color-success` now — the spec's `ok`, which the
  // palette tables spend on "posted / paid". The ratchet only shrinks.
  "components/sapient/VideoFeedback.tsx",
  "components/settings/CreatorSettingsSections.tsx",

  // ── Hues with no token at all ──────────────────────────────────────────
  // violet / purple / sky / teal / cyan / orange / pink. The V2.1 palette is
  // one pigment plus ok/warn/danger; there is deliberately no token for a
  // fifth or sixth decorative hue. Inventing one to clear this scan would be
  // the opposite of the fix. Each of these needs a design call — collapse onto
  // an existing token, or accept the hue and add it to the spec.
  //
  // `app/brand/creators/[id]/page.tsx` CAME OFF this list (2026-08, the
  // main→V2 catch-up merge). Its arbitrary per-STAT hues (views cyan, videos
  // violet) were the entry's whole reason to exist, and main had already
  // collapsed them onto one metric hue for parity with the community twin — so
  // the design call the entry was waiting for had been made, and the merge
  // only had to spend it in tokens (--color-primary for the counts,
  // --color-success for the money stat). The ratchet only turns one way.
  "components/campaigns/wizard/JoinStepConnect.tsx",

  // ── The four session-mode banners ──────────────────────────────────────
  // StudentView (teal) / Impersonation (amber) / AdminImpersonation (rose) /
  // PreviewRole (indigo) are a colour-CODED system: the hue is how you tell at
  // a glance which abnormal session you are in, which is a safety signal, not
  // decoration. Four distinguishable identities need four theme-stable filled
  // surfaces; the token set provides two (--accent-fill, --danger-fill) plus
  // --loud and --elevated, and the status tokens fail contrast on --loud in
  // Day. Converting a subset would leave the SYSTEM half-migrated, which is
  // the exact complaint this sweep exists to fix — so all four are deferred
  // together, pending a spec decision on session-mode chrome.

  // ── Platform brand colours, plus the files that mix them with real debt ──
  // A platform glyph's colour is NOT a token: YouTube red and Instagram pink
  // are those companies' brands. The sweep froze every line rendering a
  // platform glyph. These files still appear because they hold OTHER debt on
  // non-glyph lines; note that --color-instagram and --color-tiktok exist but
  // there is no --color-youtube, so YouTube's red has nowhere to go yet.
  "components/posts/DriveAutoPostSettings.tsx",
  "components/posts/ReferenceVideoViewer.tsx",

  // ── Standalone surfaces on their own local palette ──────────────────────
  // app/review/[token]/** is the public, unauthenticated review page and is
  // built on a self-contained slate scale rather than the app tokens; /terms,
  // /privacy and /data-deletion-status are static legal pages. Each is a
  // single-surface migration, independent of everything above.
  "app/data-deletion-status/page.tsx",
  "app/privacy/page.tsx",
  "app/terms/page.tsx",

  // ── Non-UI / dev-only ──────────────────────────────────────────────────
  // A route handler returning class-name strings as data, a design-lab page,
  // a form-control accent, and a debug scan view.
  "components/sapient/ScanResults.tsx",

  // ── Lit up by the white/black widening (2026-08 severity-1 sweep) ──────
  // `white` and `black` only entered HARDCODED_PALETTE in that sweep, so every
  // entry below is a file this scan had never been able to see. The audit that
  // drove the sweep judged this family occurrence-by-occurrence and cleared most
  // of it as correct-on-dark — a `bg-black/60` modal scrim, a white label on a
  // fixed-dark fill, /fable which is theme-LOCKED dark by its own layout. Those
  // entries mean "not yet re-judged by this guard", NOT "known broken"; the point
  // of listing them is that the ratchet now covers all NEW code.
  //
  // The ones carrying a TODO(contrast) ARE known defects with a named
  // owner-facing symptom, and every one of them is outside this sweep’s file
  // ownership. They are the routing list.
  // TODO(contrast): same hover-tint loss in Day
  // TODO(contrast): hover:bg-white/5 with no light pair: the status buttons give zero hover feedback in Day, and a bg-white/5 badge is an invisible pill
  "app/admin/components/AdminFeedbackTab.tsx",
  // TODO(contrast): same hover-tint loss in Day
  "app/admin/components/invoices/InvoiceFormModal.tsx",
  // `app/admin/components/portfolio-builder/PortfolioDetail.tsx` CAME OFF this
  // list (2026-08-26, the admin design sweep). Its only offenders were two
  // `bg-black/40` <pre> blocks holding the build stdout/stderr, with
  // `text-themed` ink on them — a black plate under near-black type on a Day
  // card, i.e. the build log was unreadable in the light theme. Both are
  // `--surface-secondary` with a hairline now.
  // `app/admin/escrow/page.tsx` CAME OFF this list (2026-08-26, the admin
  // design sweep). Its only offender was that private toggle copy — a
  // `bg-white` thumb with no ring, the same invisible OFF switch
  // EscrowAutoTopupCard had. It renders the shared `components/ui/Toggle`
  // now, which carries the ring that gives the off state an edge.
  "app/community/dashboard/charts/ContentSection.tsx",
  "app/fable/guide/page.tsx",
  // TODO(contrast): in Night every marketing CTA (Get Started, the pricing buy button, contact submit) goes blank on hover — 2.19:1 — and the TikTok glyph in the account mockup vanishes into a white dot
  "app/LandingClient.tsx",
  // TODO(contrast): the “You” badge marking the viewer’s own row is 2.74:1 in Night
  "components/campaigns/CampaignCreatorLeaderboard.tsx",
  "components/campaigns/CampaignLeaderboard.tsx",
  "components/campaigns/wizard/JoinStepBasics.tsx",
  "components/campaigns/wizard/StepBasics.tsx",
  // TODO(contrast): UNKNOWN-2: a white play glyph over a <video> whose signed URL failed may land on the near-white page
  "components/community/MemberCourseView.tsx",
  // TODO(contrast): same, and this one has NO scrim at all behind the glyph
  "components/community/MemberRoadmapView.tsx",
  "components/editor/EditorMarketplaceBoard.tsx",
  "components/fable/ChannelCanvas.tsx",
  "components/fable/DropletSection.tsx",
  "components/fable/FableFooter.tsx",
  "components/fable/GrindMarquee.tsx",
  "components/fable/HeroSection.tsx",
  "components/fable/PoolsSection.tsx",
  // `components/inspiration/AddToPlannerSlideout.tsx` CAME OFF this list
  // (2026-10-29): its only offender was the player's `bg-black` plate, which
  // now lives in VideoDetailBody (already listed) since the slide-out renders
  // that shared body.
  "components/inspiration/AskPanelFullPage.tsx",
  // TODO(contrast): the “Copied” checkmark is 1.05:1 on its black pill in Day (a toast still fires)
  "components/inspiration/CopyLinkButton.tsx",
  "components/inspiration/InlineVideoPlayer.tsx",
  // TODO(contrast): view-count metric washes out to 2.4:1 in the fallback/loading state
  "components/inspiration/PopularCreatorCard.tsx",
  // TODO(contrast): same expired-thumbnail glyph loss on the format cards
  "components/inspiration/TrendingFormatCard.tsx",
  // TODO(contrast): the platform glyph disappears on any tile whose thumbnail expired, and the velocity number (“12K/hr” — the reason the tile is on the grid) is dark blue on a dark scrim at 1.6:1 in Day
  "components/inspiration/TrendingNowSection.tsx",
  "components/inspiration/VideoDetailBody.tsx",
  "components/landing/InteractiveDemo.tsx",
  // TODO(contrast): same gradient-scrim metric washout in the loading state
  "components/marketplace/CreatorProfileView.tsx",
  // TODO(contrast): “View profile ↗” has no outline and no hover edge in Day — it reads as loose text, not a button
  "components/marketplace/ViewProfileButton.tsx",
  "components/onboarding/StepCampaign.tsx",
  "components/portfolio/FormSteps.tsx",
  "components/posts/InspirationPickerPanel.tsx",
  // TODO(contrast): the earnings calculator’s ONLY forward CTA loses its label on hover in Night
  "components/pricing/EarningsFlow.tsx",
  // TODO(contrast): the brand-colour preview swatch loses its edge when the chosen colour is light
  "components/settings/BrandSettingsSections.tsx",
  // TODO(contrast): mirrored copy of the same swatch defect — fix both together
  "components/settings/CommunitySettingsSections.tsx",
  "components/shadcn/alert-dialog.tsx",
  "components/shadcn/dialog.tsx",
  "components/shadcn/sheet.tsx",
  "components/ui/Modal.tsx",
  "components/ui/SlideoutPanel.tsx",
];

const EXCLUDED_DIR_SEGMENTS = new Set([
  "node_modules",
  "__tests__",
  ".next",
  ".claude",
]);

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (EXCLUDED_DIR_SEGMENTS.has(entry)) continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Strip comments before matching.
 *
 * ⚠️ WHY THIS EXISTS. The scan matches raw strings against whole-file source, so
 * a docblock saying "`bg-blue-600` is banned — use --color-primary" counts as a
 * VIOLATION unless comments are removed first. That is backwards: writing the
 * rule down is the behaviour we want. The sibling guard
 * (app/__tests__/boot-path-ripple-loader.test.tsx) shipped with exactly this bug
 * and two files tripped it, both explaining the ban they were obeying.
 *
 * Deliberately crude (block + line comments, no string-literal awareness). A
 * class name lives in a JSX/TSX attribute, never inside a comment, so removing
 * comments cannot hide a real offender — only stop a false one.
 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const allFiles = SCAN_ROOTS.flatMap((root) => listSourceFiles(path.join(REPO_ROOT, root)));

function relPathOf(full: string): string {
  return path.relative(REPO_ROOT, full).split(path.sep).join("/");
}

function offends(relOrFull: string): boolean {
  return codeOnly(readFileSync(relOrFull, "utf8"))
    .split("\n")
    .some((line) => !isPairedThemeIdiomLine(line) && HARDCODED_PALETTE.test(line));
}

describe("V2.1 palette adoption — no hardcoded Tailwind colors outside the frozen allowlist", () => {
  it("found source files to scan (the walker itself isn't silently empty)", () => {
    expect(allFiles.length).toBeGreaterThan(500);
  });

  it("no file uses a raw Tailwind palette class outside the allowlist", () => {
    const offenders = allFiles
      .filter((full) => offends(full))
      .map(relPathOf)
      .filter((rel) => !NOT_YET_CONVERTED.includes(rel))
      .sort();

    // A failure here means NEW code introduced a raw palette class. Fix the
    // code — do not add the file to NOT_YET_CONVERTED. That list only shrinks.
    expect(offenders).toEqual([]);
  });

  it("every allowlist entry still exists and still offends (the list can only shrink)", () => {
    const stale = NOT_YET_CONVERTED.filter((rel) => {
      const full = path.join(REPO_ROOT, rel);
      try {
        return !offends(full);
      } catch {
        return true; // file is gone — the entry is stale either way
      }
    }).sort();

    // Delete these entries: the files are converted (or deleted), and a stale
    // ceiling is how the ratchet silently stops ratcheting.
    expect(stale).toEqual([]);
  });

  it("the allowlist has no duplicate entries", () => {
    const dupes = NOT_YET_CONVERTED.filter((rel, i) => NOT_YET_CONVERTED.indexOf(rel) !== i);
    expect(dupes).toEqual([]);
  });
});

describe("V2.1 palette adoption — the fallback surfaces stay converted", () => {
  /**
   * The owner's complaint was specifically about what renders INSTEAD of a
   * page. These are the surfaces the page-by-page redesign structurally could
   * not reach, so they get a named check rather than relying on the repo-wide
   * scan above: if one of them is ever rewritten from scratch, this says why it
   * matters before the diff lands.
   */
  const FALLBACK_SURFACES = [
    "app/error.tsx",
    "app/global-error.tsx",
    "app/posts/create/error.tsx",
    "app/campaigns/[id]/error.tsx",
    "app/finances/error.tsx",
    "app/brand/payments/error.tsx",
    "components/layout/TrialGate.tsx",
    "components/layout/ReconcileGate.tsx",
    "components/access/ImpersonationGuardStates.tsx",
    "components/posts/EmptyStatusRow.tsx",
    "components/posts/PlannerEmptyState.tsx",
    "app/reconcile/page.tsx",
    "app/enable-creator/page.tsx",
    // app/preview/layout.tsx was here until 2026-08-26. The whole app/preview/
    // route was deleted upstream (2eece0aba, "the screenshot-preview index
    // whose every card 404'd"), so the entry named a file that does not exist
    // and the case could only ever be red.
  ] as const;

  it.each(FALLBACK_SURFACES)("%s uses no raw palette class", (rel) => {
    expect(offends(path.join(REPO_ROOT, rel))).toBe(false);
  });

  /**
   * All six error boundaries render the same card. They used to render three
   * different ones — two on `glass-button-primary`, one hand-rolling the
   * accent fill with a raw `#7C96FF` hover, three still on `bg-blue-600` — and
   * a user who hit two of them saw two different products. The primary action
   * is the app's canonical primary button in every one of them.
   */
  const ERROR_BOUNDARIES = [
    "app/error.tsx",
    "app/global-error.tsx",
    "app/posts/create/error.tsx",
    "app/campaigns/[id]/error.tsx",
    "app/finances/error.tsx",
    "app/brand/payments/error.tsx",
  ] as const;

  it.each(ERROR_BOUNDARIES)("%s renders the canonical primary button", (rel) => {
    const source = readFileSync(path.join(REPO_ROOT, rel), "utf8");
    expect(source).toMatch(/glass-button-primary/);
  });

  it.each(ERROR_BOUNDARIES)("%s wears the V2.1 frame, not a plate shadow", (rel) => {
    const source = codeOnly(readFileSync(path.join(REPO_ROOT, rel), "utf8"));
    expect(source).toMatch(/border-\[var\(--border-strong\)\]/);
    expect(source).toMatch(/outline-\[var\(--hairline\)\]/);
    expect(source).not.toMatch(/shadow-lg/);
  });
});

describe("--loud-link is the only place product UI may name the lifted Klein", () => {
  /**
   * ⚠️ THIS WENT RED IN THE 2026-08-26 CATCH-UP MERGE AND IT WAS RIGHT TO.
   * The tailwind wiring (`'loud-link': 'var(--loud-link)'`) survived the merge
   * and all five consumers survived it; only the DECLARATION in globals.css was
   * lost, because the merge took production's :root block wholesale. The token
   * is restored in the display-surface bridge there, derived from production's
   * own --accent-midnight plate. Unchanged assertions.
   */
  it("is declared in globals.css and wired through tailwind", () => {
    const css = readFileSync(path.join(REPO_ROOT, "app/globals.css"), "utf8");
    expect(css).toMatch(/--loud-link:\s*#7C96FF/i);
    const tw = readFileSync(path.join(REPO_ROOT, "tailwind.config.ts"), "utf8");
    expect(tw).toMatch(/['"]loud-link['"]:\s*['"]var\(--loud-link\)['"]/);
  });

  it("does not hardcode #7C96FF in app/ or components/ code", () => {
    const HEX = /#7[Cc]96[Ff]{2}\b/;
    const hits: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const file of listSourceFiles(path.join(REPO_ROOT, root))) {
        const source = codeOnly(readFileSync(file, "utf8"));
        if (HEX.test(source)) hits.push(relPathOf(file));
      }
    }
    expect(hits).toEqual([]);
  });
});
