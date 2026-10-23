/**
 * __tests__/editor-onboarding-surface-not-self-403.test.ts
 *
 * ═══ THE CLOSED LOOP THIS PINS ═════════════════════════════════════════════
 * `/editor/onboarding` is the page an APPROVED editor uses to finish
 * onboarding. Every card on it reads or writes through an `/api/editor/*`
 * route, and `requireEditor()` 403s an un-onboarded editor unless the call site
 * passes `allowIncompleteOnboarding`. None of them did, so the page 403'd
 * itself. Measured live on an approved, un-acknowledged editor:
 *
 *   403 /api/editor/videos          403 /api/editor/withdrawals
 *   403 /api/editor/tax-form        403 /api/editor/locale
 *   403 PUT /api/editor/payout-account -> "Finish your editor onboarding first"
 *
 * The tax card then rendered *"Could not load your tax form status. Refresh to
 * try again."* — advice that can never work, because the refresh 403s
 * identically. A gate that blocks the steps that clear it is a closed loop.
 *
 * `RequireEditorOptions`' own docblock caused this: it said the flag is set
 * "ONLY by the onboarding surface itself (`/api/editor/onboarding`)", which
 * read as one endpoint. The onboarding surface is a PAGE with many endpoints
 * behind it.
 *
 * ═══ WHY A SOURCE CONTRACT ═════════════════════════════════════════════════
 * The failure is a missing argument at a call site, and it is invisible to any
 * single route's own tests — each route behaves correctly for an ONBOARDED
 * editor, which is what they all exercise. What has to be pinned is the
 * relationship between the page's fetch list and the routes' call sites, and
 * that is a fact about the source.
 *
 * ═══ AND THE HALF THAT MATTERS MORE ════════════════════════════════════════
 * `POST /api/editor/withdrawals` must NEVER get the flag. It is the money-out
 * door, and the tax certificate + payout destination it depends on are exactly
 * what onboarding produces. The GET/POST split in that one file is the whole
 * rule in miniature, so it is asserted directly.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const FLAG = "allowIncompleteOnboarding: true";

/**
 * Every route the onboarding page's cards reach, with how many `requireEditor`
 * call sites in that file must carry the flag.
 *
 * `expected` is a COUNT rather than a boolean so that adding a new handler to
 * one of these files without deciding about the flag turns this red instead of
 * riding on a sibling's.
 */
const ONBOARDING_ROUTES: readonly { file: string; expected: number; why: string }[] = [
  {
    file: "app/api/editor/tax-form/route.ts",
    expected: 3,
    why: "GET draws the card, PUT answers the residency question, POST files the upload",
  },
  {
    file: "app/api/editor/tax-form/upload-url/route.ts",
    expected: 1,
    why: "the presign behind the card's Upload button",
  },
  {
    file: "app/api/editor/payout-account/route.ts",
    expected: 2,
    why: "GET draws EditorPayoutDestinationCard, PUT is its Save button",
  },
  {
    file: "app/api/editor/locale/route.ts",
    expected: 2,
    why: "language + country are asked FOR onboarding",
  },
  {
    file: "app/api/editor/videos/route.ts",
    expected: 1,
    why: "the work card; an un-onboarded editor has no assignments so it returns empty",
  },
  {
    file: "app/api/editor/withdrawals/route.ts",
    expected: 1,
    why: "GET only — the earnings card. POST is the money-out door and keeps the gate",
  },
];

describe("the editor onboarding page does not 403 its own cards", () => {
  for (const { file, expected, why } of ONBOARDING_ROUTES) {
    it(`${file} passes the flag on ${expected} call site(s) — ${why}`, () => {
      const src = read(file);
      const flagged = src.split(FLAG).length - 1;
      expect(
        flagged,
        `${file} should pass \`${FLAG}\` on exactly ${expected} requireEditor() ` +
          `call site(s). If you added a handler here, decide deliberately: pass ` +
          `it when an editor must reach this TO FINISH onboarding (or it is a ` +
          `read-only card on that page), and never when it spends, claims, or ` +
          `takes money out. Then update this count.`,
      ).toBe(expected);
    });
  }

  it("every route the onboarding view fetches is in the list above", () => {
    // Self-maintaining: add a fetch to the view and this fails until the route
    // is accounted for. The view's own two fetches plus /api/editor/onboarding,
    // which is exempt by construction (it is the route that CLEARS the gate and
    // has always passed the flag).
    const view = read("components/editor/EditorOnboardingView.tsx");
    const fetched = new Set(
      [...view.matchAll(/fetch\("(\/api\/editor\/[^"?]+)/g)].map((m) => m[1]),
    );
    fetched.delete("/api/editor/onboarding");
    const covered = new Set(
      ONBOARDING_ROUTES.map((r) =>
        r.file.replace(/^app/, "").replace(/\/route\.ts$/, ""),
      ),
    );
    const uncovered = [...fetched].filter((p) => !covered.has(p));
    expect(
      uncovered,
      "EditorOnboardingView fetches these and they are not in ONBOARDING_ROUTES, " +
        "so nothing checks whether they 403 an un-onboarded editor.",
    ).toEqual([]);
  });

  it("the cards the view mounts are the ones this file knows about", () => {
    // If a new card is imported into the onboarding view, its fetches are NOT
    // in the view file and the check above cannot see them. Failing here is the
    // prompt to add that card's route to ONBOARDING_ROUTES by hand.
    const view = read("components/editor/EditorOnboardingView.tsx");
    const cards = [...view.matchAll(/import \{ (Editor\w*Card)\b/g)].map((m) => m[1]);
    expect(new Set(cards)).toEqual(
      new Set(["EditorPayoutDestinationCard", "EditorTaxFormCard"]),
    );
  });
});

describe("the money-out door keeps the full onboarding gate", () => {
  it("POST /api/editor/withdrawals does NOT pass the flag", () => {
    const src = read("app/api/editor/withdrawals/route.ts");
    const post = src.slice(src.indexOf("async function postHandler"));
    expect(
      post.includes(FLAG),
      "postHandler in app/api/editor/withdrawals/route.ts must NOT pass " +
        `\`${FLAG}\`. Withdrawing depends on a filed tax certificate and a ` +
        "confirmed payout destination — the two things onboarding produces. " +
        "Reading the balance while onboarding is the GET; asking for the money " +
        "is not.",
    ).toBe(false);
  });

  it("the GET/POST split in that file is real, not an artefact of ordering", () => {
    const src = read("app/api/editor/withdrawals/route.ts");
    const get = src.slice(
      src.indexOf("async function getHandler"),
      src.indexOf("async function postHandler"),
    );
    expect(get.length).toBeGreaterThan(0);
    expect(get).toContain(FLAG);
  });
});
