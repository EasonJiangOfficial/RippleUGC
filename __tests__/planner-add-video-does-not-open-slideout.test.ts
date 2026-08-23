/**
 * ADDING A VIDEO MUST NOT OPEN THE SLIDE-OUT.
 *
 * Owner, repeatedly — 2026-08-10 (*"when u add a new ropw it shpuldnt trigger
 * the slideout the user should be able to add new roles back to back"*) and
 * again: *"I've told you this multiple times now but when a person adds a video
 * to their planner, it should not automatically trigger the slide out"*.
 *
 * It kept coming back because the fix kept being made PER CALL SITE. The
 * `openAfterCreate` parameter on `createDraftPost` defaulted to `true`, so every
 * add affordance that said nothing inherited the wrong behaviour — "+ Add a
 * video" was patched to pass `false`, "+ New video" never was, and the next add
 * button would have inherited it too. THE DEFAULT IS THE FIX: silence now means
 * "don't open", so this cannot regress by omission.
 *
 * Source-text guard, matching the established pattern for this component
 * (__tests__/planner-slideout-dismiss-guard.test.ts,
 * worker/__tests__/drive-import-sort-order.source.test.ts).
 * `PostPlannerTable` is a ~2,900-line client component wired to five fetches
 * and is not mounted anywhere in the suite; the wiring is what regresses, and
 * the wiring is what this reads. Behaviour was also verified in the browser.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const table = readFileSync(
  join(process.cwd(), "components/posts/PostPlannerTable.tsx"),
  "utf8",
);

describe("planner — adding a video never auto-opens the slide-out", () => {
  it("createDraftPost defaults openAfterCreate to FALSE", () => {
    expect(table).toMatch(/openAfterCreate = false,/);
    // The old default is the whole bug. It must not come back.
    expect(table).not.toMatch(/openAfterCreate = true,/);
  });

  it('"+ New video" (handleNewInBrand) passes no open flag, so it stays shut', () => {
    const start = table.indexOf("const handleNewInBrand = useCallback(");
    expect(start).toBeGreaterThan(-1);
    const body = table.slice(start, table.indexOf("const addRowCampaignId", start));
    const call = body.slice(body.indexOf("createDraftRef.current("));
    const args = call.slice(0, call.indexOf(");"));
    // campaignId, slot.scheduledAt, QUICK_ADD_SLOT, phase — and nothing else.
    expect(args).not.toMatch(/\btrue\b/);
    expect(args).toContain("QUICK_ADD_SLOT");
  });

  it('"Add a video" (handleAddToPhase) stays shut', () => {
    const start = table.indexOf("const handleAddToPhase = useCallback(");
    expect(start).toBeGreaterThan(-1);
    const body = table.slice(start, table.indexOf("if (isLoading)", start));
    const call = body.slice(body.indexOf("createDraftRef.current("));
    expect(call.slice(0, call.indexOf(");"))).not.toMatch(/\btrue\b/);
  });

  it("exactly ONE caller opts in, and it is the placeholder ROW CLICK", () => {
    // A row click opening the row it clicked is not an "add". Any SECOND opt-in
    // is a new add affordance that has re-armed the bug.
    const optIns = table.match(/^\s*true,\s*$/gm) ?? [];
    expect(optIns).toHaveLength(1);

    const start = table.indexOf("const handleRowClick = useCallback(");
    const end = table.indexOf("const handlePhaseChange", start);
    expect(table.slice(start, end)).toMatch(/coerceCreativePhase\(post\.creativePhase\),[\s\S]*?true,/);
  });

  it("createDraftPost has exactly ONE onRowClick call, and it is guarded", () => {
    // The create path may open the panel only behind the opt-in flag. An
    // unguarded call inside createDraftPost is the bug re-armed.
    const start = table.indexOf("const createDraftPost = useCallback(");
    const end = table.indexOf("createDraftRef.current = createDraftPost", start);
    const body = table.slice(start, end);
    expect(body.match(/onRowClick\(/g) ?? []).toHaveLength(1);
    expect(body).toMatch(/if \(openAfterCreate\) \{\s*\n\s*onRowClick\(/);
  });
});

/**
 * The neighbouring slide-out behaviour must survive this change untouched:
 * the deferred unmount past a 220ms exit, and the planner NOT being remounted
 * (which is what preserves scroll position across open→close).
 */
describe("planner — deferred-unmount and scroll preservation not regressed", () => {
  const page = readFileSync(
    join(process.cwd(), "app/posts/create/page.tsx"),
    "utf8",
  );

  it("keeps the deferred unmount keyed to SLIDEOUT_EXIT_MS", () => {
    expect(page).toContain(
      'import { SLIDEOUT_EXIT_MS } from "@/components/ui/SlideoutPanel"',
    );
    expect(page).toMatch(/setSlideoutMounted\(false\);\s*\},\s*SLIDEOUT_EXIT_MS/);
  });

  it("keeps the page-level <Suspense fallback={null}>", () => {
    expect(page).toMatch(/<Suspense fallback=\{null\}>/);
  });

  it("does not remount the planner on slide-out state (no key= on the table)", () => {
    const at = page.indexOf("<PostPlannerTable");
    expect(at).toBeGreaterThan(-1);
    expect(page.slice(at, page.indexOf("/>", at))).not.toMatch(/\bkey=/);
  });
});
