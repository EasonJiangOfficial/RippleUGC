/**
 * ⛔ EVERY TRANSLATED SURFACE RENDERS NO HARD-CODED ENGLISH.
 *
 * ⚠️ THE FILENAME SAYS "editor" AND IS NOW HALF RIGHT. It was written when
 * i18n covered the editor route and nothing else. Since 2026-08-31 it also
 * covers the LANDING page and the three components that page mounts. The name
 * is kept so the history and every reference to it stay findable; SURFACE_ROOTS
 * below is the real definition of what it guards.
 *
 * ═══ WHY THIS GUARD EXISTS ═════════════════════════════════════════════════
 * The editor i18n catalogue (`lib/i18n/en/**`) was written first and the
 * components were wired to it second, and for a while the second half simply
 * did not happen: 402 English keys existed, all four locales translated all
 * 402 of them, and only EIGHT of roughly twenty-five editor components ever
 * called `useEditorT`. The catalogue was complete and the screen was still in
 * English, which is the worst possible failure shape because every artefact a
 * reviewer looks at (the key count, the four locale files, the passing
 * catalogue tests) says the feature is finished.
 *
 * The owner found it by switching to Hindi and reading the page. That is not a
 * regression test. This is.
 *
 * ═══ WHAT IT ASSERTS ═══════════════════════════════════════════════════════
 * For every file on the editor surface: no string that a user READS is a
 * literal in the component. It must come through `t(...)` from `useEditorT`.
 *
 * ═══ HOW IT DECIDES WHAT A USER READS ══════════════════════════════════════
 * Parsed with the TypeScript compiler, not grepped, so "is this a comment?"
 * and "is this JSX text?" are answered by the scanner. Deliberately the SAME
 * three collection rules as `__tests__/copy/no-emdash-ui.test.ts`, because two
 * guards over "user-visible copy" that disagree about what that means are two
 * guards that each miss what the other catches:
 *
 *   • JSX text nodes                <p>Earnings calendar</p>
 *   • user-visible JSX attributes   aria-label / title / placeholder / alt / …
 *   • toast.* arguments             toast.error("Could not save")
 *
 * A literal passed to `t(...)` is a KEY, not copy, and is skipped: that is the
 * whole point of the file. Same for `useEditorT("earnings")`.
 *
 * ═══ THE EXCEPTION MECHANISM, AND WHY IT IS A COMMENT AND NOT A LIST ═══════
 * Some English on this surface is CORRECT English: brand names (Ripple,
 * Discord, PayPal), container formats (MP4, PDF), and the identifiers of real
 * IRS documents (W-9, W-8BEN) name things that exist in the world under those
 * names in every language. Translating "W-9" makes the form unfindable.
 *
 * A frozen central allowlist keyed by string would work exactly once and then
 * become a file that every future change has to fight. So an exception is
 * annotated AT THE SITE with `i18n-exempt`, on the same line or the line
 * above, and the reason is written next to it:
 *
 *     <span>W-9</span>{/* i18n-exempt: names a real IRS form *}{/*
 *     // i18n-exempt: brand name
 *     <p>Discord</p>
 *
 * The reviewer of the diff sees the exemption and its reason in the same hunk
 * as the string. Nobody has to open this file to add one, and nobody can add
 * one without saying why.
 *
 * `WORDLESS` below covers the enormous, boring case that needs no annotation
 * at all: punctuation, separators, digits, glyphs. `·`, `/`, `%`, `$`, `to`
 * are not sentences.
 *
 * ═══ WHAT IS OUT OF SCOPE, ON PURPOSE ══════════════════════════════════════
 * See EXCLUDED. Three components live under `components/editor/` or
 * `components/editing/` and are NOT editor surfaces: they render only on
 * CREATOR or ADMIN screens, which sit outside `EditorLocaleProvider`, where
 * `useEditorT` correctly falls back to English. Extracting them would move
 * copy into a catalogue that nothing on their screens ever reads. The argument
 * for each is written out in the catalogue docblocks (`lib/i18n/en/jobs.ts`
 * and `lib/i18n/en/earnings.ts`); it is summarised per entry below so this
 * file is readable on its own.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";
import ts from "typescript";

const ROOT = process.cwd();

/**
 * The roots that make up the editor surface.
 *
 * `app/editor/**` is the route group; `components/editor` and
 * `components/editing` are what those routes mostly mount.
 *
 * ⚠️ THE LAST TWO ENTRIES ARE THE INTERESTING ONES, AND THEY ARE WHY THIS IS
 * A LIST AND NOT A `components/editor*` GLOB. An editor route can mount a
 * component that lives ANYWHERE, and the first version of this guard passed
 * completely while two whole screens were still in English:
 *
 *   components/workspace/dashboard — `/editor/dashboard` is a four-line
 *     wrapper around `EditorDashboardView`. It is the FIRST page an editor
 *     lands on, and a Hindi run of it rendered 7 translated lines out of 276.
 *   components/finances/EarningsCalendar.tsx — reached through
 *     `components/editor/EditorEarningsCalendar.tsx`, which was itself fully
 *     wired, so every per-file check looked finished. It holds "Earnings
 *     calendar", "Best day", "Best week" and "Paid days": the exact strings
 *     the owner screenshotted and asked about twice.
 *
 * Both were found by RENDERING the app in Hindi and reading it, not by any
 * test. So when this guard is green, that means "no hard-coded English in the
 * directories named here" and NOT "the editor is fully translated". Those are
 * the same sentence only for as long as this list keeps up.
 *
 * ⛔ THEREFORE: when an editor route starts mounting a component from a new
 * directory, ADD THAT DIRECTORY HERE. A one-hop import walk was considered
 * instead and rejected: it drags in every shared primitive (Button, Card,
 * Modal, PageHeader) and turns this into the noisy guard nobody keeps.
 */
const SURFACE_ROOTS = [
  "app/editor",
  /**
   * ⚠️ NOT UNDER `/editor`, AND IT IS THE FIRST SCREEN OF ALL. `/become-editor`
   * is where an editor APPLIES, and middleware.ts confines `/editor` to
   * accounts that already hold a seat, so the applicant could never be there.
   * It sat outside this guard until 2026-08-31 and was 100% hard-coded English
   * the whole time — including a fork of `EditorApplicationForm` whose
   * translated original was already in all four catalogues and rendered by
   * nobody. The page now mounts `EditorLocaleProvider persist={false}`, so
   * every string on it resolves against the reader's language and belongs
   * under this guard exactly like the workspace does.
   */
  "app/become-editor",
  "components/editor",
  "components/editing",
  "components/workspace/dashboard",
  "components/finances/EarningsCalendar.tsx",
  /**
   * ═══ THE LANDING PAGE, 2026-08-31 — AND THE NAME OF THIS FILE NOW LIES ═══
   *
   * Owner, verbatim: *"also have it on the landing page nav bar too to
   * translate the landing page"*. i18n used to be, by an explicit decision in
   * `lib/i18n/locales.ts`, "ONE confined surface": the editor route. The owner
   * moved that boundary, so the guard follows it. `app/page.tsx` mounts
   * `EditorLocaleProvider persist={false}` (a visitor has no account and
   * `/api/editor*` is behind the editor gate, so nothing can round-trip to the
   * server) and every string on it resolves against the visitor's language.
   *
   * ⚠️ THE THREE COMPONENT ROOTS ARE THE SAME LESSON THIS FILE ALREADY
   * LEARNED ONCE, in the note above about `components/workspace/dashboard`: a
   * page is not translated because its own file is. `app/page.tsx` mounts
   * `InteractiveDemo` (the animated product mock in the hero), `EarningsFlow`
   * (the four-question pricing flow) and `PlanEarningsBadge`. Between them
   * they are ninety-odd user-visible strings that no per-file check of
   * `app/page.tsx` would ever see.
   *
   * `components/i18n` is the language CONTROL itself (`LanguagePopover`),
   * mounted by both the editor rail and the landing nav. A switcher whose own
   * chrome is hard-coded English is the joke this whole feature is about.
   *
   * ⚠️ `components/pricing` is ALSO mounted by `/pricing`, which does NOT
   * render a locale provider. That is fine and is not a second mechanism:
   * `useEditorT` falls back to English outside a provider, so those screens
   * render exactly as they did. It does mean a key added for them is only
   * reachable in a language on the landing page, which is the honest state of
   * things until somebody asks for `/pricing` too.
   */
  "app/LandingClient.tsx",
  "components/landing",
  "components/pricing",
  "components/i18n",
  /**
   * ═══ THE EDITORS' PITCH PAGE, 2026-09-01 ════════════════════════════════
   *
   * Owner: *"for the translation on editors page it should carry over to the
   * become editor route and form"*. `/become-editor` and its form were already
   * translated and already on this list; `/editors`, the public front door that
   * leads to them, had no i18n at all, so there was nothing to carry FROM.
   *
   * ⚠️ THIS GUARD ALONE DOES NOT COVER THIS FILE, AND SAYING SO IS THE POINT.
   * `EditorsClient.tsx` keeps its copy in three module-level data arrays
   * (`SPECS`, `STEPS`, `RULES`). This guard reads JSX text, copy attributes and
   * `toast.*` arguments — it cannot see a string literal inside an array
   * initialiser, so it would have gone green with a third of the page still in
   * English. That is the same miss the `components/workspace/dashboard` note
   * above describes, arriving by a different door. The arrays were extracted by
   * hand and deliberately; if this page grows another one, it needs the same
   * treatment and this guard will NOT tell you.
   */
  "app/editors",
];

/**
 * ⛔ NOT EDITOR SURFACES, despite their directory. Each renders ONLY outside
 * `EditorLocaleProvider`, so a key added for it would never resolve to
 * anything but English anyway.
 */
const EXCLUDED = new Set([
  // Mounted only by components/settings/CreatorSettingsSections.tsx: a CREATOR
  // reading their own settings. Also read as SOURCE TEXT by
  // __tests__/components/editor-controls-placement.guard.test.ts.
  "components/editor/CreatorEditorRoster.tsx",
  // No production mount at all. The only reference outside its own file and
  // test is a comment in EditorMarketplaceBoard.tsx.
  "components/editor/EscalationInbox.tsx",
  // The CREATOR asking for an edit, not the editor doing one. Reached only
  // through components/posts/PlannerSlideout.tsx.
  "components/editing/PostEditRequestPanel.tsx",
  // Mounted only by PostEditRequestPanel; its own docblock calls it "THE
  // CREATOR'S LATE CHOICE".
  "components/editing/LateChoiceCard.tsx",
  // ── VA-ONLY, inside an otherwise editor-reachable directory ──────────────
  // `components/workspace/dashboard` is on the surface because the EDITOR
  // dashboard lives there, but these two are mounted only from `app/va/**`,
  // which never renders `EditorLocaleProvider`. A key for them would resolve
  // to English forever, so extracting them would move copy and translate
  // nothing. If VAs ever get their own language, they need their own locale
  // provider first, and this exclusion is the thing to revisit.
  "components/workspace/dashboard/VaDashboardView.tsx",
  "components/workspace/dashboard/VaShiftCard.tsx",
]);

/** JSX attributes whose string value is rendered to, or read out to, a user. */
const COPY_PROPS = new Set([
  "title",
  "label",
  "placeholder",
  "alt",
  "aria-label",
  "aria-description",
  "description",
  "sub",
  "hint",
  "note",
  "body",
  "caption",
  "emptyText",
  "actionLabel",
  "subtitle",
  "summary",
  "helperText",
  "tooltip",
]);

/**
 * A string with no run of two or more Latin letters is not a sentence in any
 * language: it is punctuation, a separator, a currency symbol, a number, or a
 * glyph. These need no annotation because there is nothing to translate.
 *
 * ⚠️ HTML ENTITIES ARE GLYPHS AND ARE STRIPPED FIRST, 2026-08-31. `&middot;`
 * renders as `·` and `&times;` as `×` — they are exactly the separators and
 * symbols the rule above already exempts. But the SOURCE spells them with
 * Latin letters, so `&rarr;`, `&ldquo;`, `&rdquo;`, `&nbsp;`, `&copy;` and
 * `&amp;` all read as "words" and were reported as untranslated copy. Nobody
 * translates a right-arrow. Stripping the entity syntax before the test asks
 * the question about the rendered GLYPH, which is what the rule was always
 * about.
 *
 * ⛔ Only entities that are ENTIRELY consumed become wordless: `&amp; Facebook`
 * still has "Facebook" in it and is still checked. This narrows nothing.
 */
const ENTITY = /&(?:[A-Za-z]+|#\d+|#[xX][0-9A-Fa-f]+);/g;
const WORDLESS = (text: string) => !/[A-Za-z]{2}/.test(text.replace(ENTITY, " "));

/** The annotation that makes a deliberate English string legal. */
const EXEMPT = /i18n-exempt/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      // Tests assert English literals on purpose; they are not the surface.
      if (entry.name === "__tests__") continue;
      walk(full, out);
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) continue;
    if (/\.(test|spec)\.tsx?$/.test(entry.name)) continue;
    const rel = relative(ROOT, full).split(sep).join("/");
    if (EXCLUDED.has(rel)) continue;
    out.push(rel);
  }
  return out;
}

function surfaceFiles(): string[] {
  const out: string[] = [];
  for (const root of SURFACE_ROOTS) {
    const abs = join(ROOT, root);
    try {
      // A root may be a whole directory or ONE file: `EarningsCalendar.tsx` is
      // the only editor-reachable component in `components/finances`, and
      // pulling in the entire directory would scan the creator's own money
      // pages, which are English by design.
      if (statSync(abs).isDirectory()) walk(abs, out);
      else if (!EXCLUDED.has(root)) out.push(root);
    } catch {
      // A root that no longer exists is a rename, and the test list below
      // asserts the surface is non-empty, so it cannot pass silently.
    }
  }
  return out.sort();
}

/** `t("key")` and `useEditorT("ns")` take KEYS, not copy. */
function isKeyArgument(node: ts.Node): boolean {
  const call = node.parent;
  if (!call || !ts.isCallExpression(call)) return false;
  const callee = call.expression.getText();
  return /(^|\.)t$/.test(callee) || /useEditorT$/.test(callee);
}

interface Finding {
  file: string;
  line: number;
  text: string;
}

function violations(rel: string): Finding[] {
  const src = readFileSync(join(ROOT, rel), "utf8");
  const lines = src.split("\n");
  const sf = ts.createSourceFile(
    rel,
    src,
    ts.ScriptTarget.Latest,
    true,
    rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const found: Finding[] = [];

  const record = (node: ts.Node) => {
    const raw = node.getText(sf);
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text || WORDLESS(text)) return;
    if (isKeyArgument(node)) return;

    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
    // The annotation may sit on the string's own line, or anywhere in the
    // comment block immediately above it. Scanning the whole block matters:
    // a good exemption states a REASON, a reason is often a sentence, and a
    // sentence wraps. Accepting only the line directly above would silently
    // stop honouring an exemption the moment somebody reflowed its comment,
    // which is the kind of guard people learn to fight instead of use.
    if (EXEMPT.test(lines[line] ?? "")) return;
    for (let i = line - 1; i >= 0; i -= 1) {
      const text = (lines[i] ?? "").trim();
      // Walk up only through contiguous comment lines, so the annotation can
      // never be picked up from unrelated code further above.
      // ⚠️ `{/*` IS ON THIS LIST OR THE ESCAPE HATCH DOES NOT EXIST IN JSX.
      // Between JSX children you cannot write a bare `/* … */`; the only legal
      // form is `{/* … */}`. So every annotation placed on the line ABOVE a
      // JSX text node started with `{`, this walk broke on the first line it
      // looked at, and the exemption was silently ignored — including the
      // exact `<span>W-9</span>{/* i18n-exempt: … */}` shape this file's own
      // docblock offers as the way to do it. Found 2026-08-31 with 26
      // correctly-annotated sites reported as violations. Same-line
      // annotations always worked, which is why it went unnoticed.
      if (
        !text.startsWith("//") &&
        !text.startsWith("*") &&
        !text.startsWith("/*") &&
        !text.startsWith("{/*")
      ) {
        break;
      }
      if (EXEMPT.test(text)) return;
    }

    found.push({ file: rel, line: line + 1, text: text.slice(0, 100) });
  };

  /** Every string-ish leaf under a node, covering `${…}` template fragments. */
  const recordLiterals = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      record(node);
      return;
    }
    node.forEachChild(recordLiterals);
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) record(node);

    if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(sf);
      if (COPY_PROPS.has(name)) recordLiterals(node.initializer);
    }

    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(sf);
      if (/^toast(\.|$)/.test(callee)) {
        for (const arg of node.arguments) recordLiterals(arg);
      }
    }

    node.forEachChild(visit);
  };
  visit(sf);
  return found;
}

describe("every translated surface renders no hard-coded English", () => {
  const files = surfaceFiles();

  it("finds the surface at all", () => {
    // A rename that emptied SURFACE_ROOTS would otherwise make every
    // assertion below pass over zero files, which is the way a source guard
    // dies quietly.
    expect(files.length).toBeGreaterThan(20);
    expect(files).toContain("components/editor/EditorTaxFormCard.tsx");
    expect(files).toContain("components/editor/EditorMarketplaceBoard.tsx");
    expect(files).toContain("app/editor/layout.tsx");
    // The applicant's screen. See the SURFACE_ROOTS note: dropping this root
    // is how the editor application was untranslated for a fortnight.
    expect(files).toContain("app/become-editor/page.tsx");
    // ⚠️ The two surfaces this guard MISSED on its first pass, pinned by name
    // so that dropping either from SURFACE_ROOTS is a failure and not a
    // quietly smaller scope. Both were found by rendering the app in Hindi.
    expect(files).toContain("components/finances/EarningsCalendar.tsx");
    expect(files).toContain("components/workspace/dashboard/EditorDashboardView.tsx");
    // And the VA screens in that same directory must stay OUT: they never
    // render under the locale provider.
    expect(files).not.toContain("components/workspace/dashboard/VaDashboardView.tsx");
    // ── THE LANDING PAGE AND WHAT IT MOUNTS ─────────────────────────────
    // Pinned by name for the same reason as the two above: these are the
    // files the owner reads in Hindi, and dropping one from SURFACE_ROOTS
    // must be a failure rather than a quietly smaller scope.
    expect(files).toContain("app/LandingClient.tsx");
    expect(files).toContain("components/landing/InteractiveDemo.tsx");
    // components/pricing/EarningsFlow.tsx and PlanEarningsBadge.tsx are deleted
    // (2026-10-23: no typeform, and the badge was its earnings model, review UI-3).
    expect(files).toContain("components/i18n/LanguagePopover.tsx");
  });

  it("⛔ routes every user-visible string through useEditorT", () => {
    const found = files.flatMap(violations);
    // Reported as one list of `path:line  text` so a failure is a work list
    // rather than a single first offender found ten times in a row.
    const report = found.map((f) => `${f.file}:${f.line}  ${f.text}`);
    expect(report).toEqual([]);
  });
});
