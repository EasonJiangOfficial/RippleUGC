/**
 * ⚠️ THIS FILE REPLACES `__tests__/api/portfolio-checkout.test.ts` (git mv).
 *
 * That file tested POST /api/portfolio/[id]/checkout — the route that opened a
 * $50 Stripe Checkout session to "keep" a creator portfolio. Every assertion in
 * it (503 without `STRIPE_PORTFOLIO_PRICE_ID`, a `line_items` price payload, a
 * `checkoutUrl` response, a persisted `stripeCheckoutSessionId`) described a
 * contract the product deliberately no longer has. On 2026-08-08 the owner
 * answered spec Q17 §3:
 *
 *   "For the free portfolio just include that in the plans. It shouldn't cost
 *    anything. Remove the $50 or payment thing."
 *
 * So the tests are INVERTED rather than deleted: this file asserts that NO code
 * path can charge for a creator portfolio, and it derives the files it checks
 * FROM THE TREE so a new portfolio surface is covered automatically.
 *
 * Every source scan strips comments first — this repo's history has comments
 * outranking real code more than once, and the modules below are heavily
 * commented precisely because the charge was removed (the prose necessarily
 * still says "$50" while explaining what went away).
 */
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "..", "..");

/** Strip // line comments, block comments and {/* … *\/} JSX comments. */
function stripComments(src: string): string {
  return src
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** Every .ts/.tsx file under `dir`, recursively, excluding tests. */
function sourceFilesUnder(dir: string): string[] {
  const abs = path.join(REPO_ROOT, dir);
  if (!existsSync(abs)) return [];
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(d)) {
      const full = path.join(d, entry);
      if (statSync(full).isDirectory()) {
        if (entry === "node_modules" || entry === "__tests__") continue;
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry)) continue;
      if (/\.test\.tsx?$/.test(entry)) continue;
      out.push(path.relative(REPO_ROOT, full));
    }
  };
  const st = statSync(abs);
  if (st.isDirectory()) walk(abs);
  else out.push(dir);
  return out;
}

/**
 * The portfolio surface, derived from the tree. If a directory here is renamed
 * away the precondition test below goes red rather than silently covering
 * nothing.
 */
const PORTFOLIO_SOURCES = [
  ...sourceFilesUnder("app/api/portfolio"),
  ...sourceFilesUnder("app/portfolio"),
  ...sourceFilesUnder("app/portfolio-maker"),
  ...sourceFilesUnder("components/portfolio"),
  ...sourceFilesUnder("lib/portfolio"),
  ...sourceFilesUnder("worker/portfolio.ts"),
];

describe("the portfolio surface exists (precondition — these guards cannot pass vacuously)", () => {
  it("found a substantial set of portfolio source files", () => {
    expect(PORTFOLIO_SOURCES.length).toBeGreaterThan(25);
  });

  it("includes the keep relay, the entitlement module and the worker", () => {
    expect(PORTFOLIO_SOURCES).toContain("app/api/portfolio/[id]/keep/route.ts");
    expect(PORTFOLIO_SOURCES).toContain("lib/portfolio/entitlement.ts");
    expect(PORTFOLIO_SOURCES).toContain("worker/portfolio.ts");
  });
});

describe("the $50 portfolio charge is GONE from the code", () => {
  it("the paid checkout route no longer exists", () => {
    expect(
      existsSync(
        path.join(REPO_ROOT, "app/api/portfolio/[id]/checkout/route.ts"),
      ),
    ).toBe(false);
  });

  it("nothing anywhere in the repo reads STRIPE_PORTFOLIO_PRICE_ID", () => {
    // Repo-wide, not just the portfolio dirs: the price id is the single
    // strongest proof that a charge is wired up, wherever it is read from.
    const scanned = [
      ...sourceFilesUnder("app"),
      ...sourceFilesUnder("lib"),
      ...sourceFilesUnder("components"),
      ...sourceFilesUnder("worker"),
    ];
    expect(scanned.length).toBeGreaterThan(200);
    const offenders = scanned.filter((rel) =>
      stripComments(readFileSync(path.join(REPO_ROOT, rel), "utf8")).includes(
        "STRIPE_PORTFOLIO_PRICE_ID",
      ),
    );
    expect(offenders).toEqual([]);
  });

  it.each(PORTFOLIO_SOURCES)(
    "%s opens no Stripe Checkout session and issues no refund",
    (rel) => {
      const code = stripComments(
        readFileSync(path.join(REPO_ROOT, rel), "utf8"),
      );
      expect(code).not.toMatch(/checkout\s*\.\s*sessions\s*\.\s*create/);
      expect(code).not.toMatch(/refunds\s*\.\s*create/);
      expect(code).not.toMatch(/\bgetStripe\s*\(/);
      expect(code).not.toMatch(/from\s+["']@\/lib\/stripe["']/);
    },
  );
});

describe("no portfolio surface still advertises a price", () => {
  it.each(PORTFOLIO_SOURCES)("%s quotes no dollar amount", (rel) => {
    const code = stripComments(readFileSync(path.join(REPO_ROOT, rel), "utf8"));
    // `$50`, `$ 50`, "50 dollars", "one-time" — any of these on a portfolio
    // surface is the product asking for money it cannot take.
    expect(code).not.toMatch(/\$\s*\d/);
    expect(code, "no 'one-time' pricing language").not.toMatch(/one[-\s]?time/i);
  });

  it("the plan-features row for the portfolio is a flat, price-free boolean", async () => {
    const { PLAN_FEATURES } = await import("@/lib/plan-features");
    const row = PLAN_FEATURES.find(
      (r) => r.name === "Creator portfolio website",
    );
    expect(row, "the portfolio row must still exist").toBeDefined();
    expect(row!.lite).toBe(true);
    expect(row!.pro).toBe(true);
    expect(row!.max).toBe(true);
  });

  it("the help bot cannot tell a user the portfolio costs money", async () => {
    const { HELP_SYSTEM_PROMPT } = await import("@/lib/help/system-prompt");
    const prompt = String(HELP_SYSTEM_PROMPT);

    // The dedicated Portfolio Maker entry: no amount, no one-off fee, and it
    // must say the word "free" (a silent omission is how it drifts back).
    const entry = prompt
      .split("\n")
      .find((l) => l.startsWith("**Portfolio Maker**"));
    expect(entry, "the Portfolio Maker entry must exist").toBeDefined();
    expect(entry!).not.toMatch(/\$\s*\d/);
    expect(entry!).not.toMatch(/one[-\s]?time/i);
    expect(entry!.toLowerCase()).toContain("free");

    // Nowhere in the prompt is a portfolio price quoted. Plan blurbs carry a
    // legitimate subscription price ($29/mo), so this is scoped to the $50
    // one-off the portfolio used to cost.
    expect(prompt).not.toMatch(/\$\s*50\b/);

    // The portfolio must not read as a tier perk. Every SOLD tier blurb that
    // exists has to describe it the same way — the Max blurb used to end
    // "plus the free Portfolio Maker", which told a Pro customer it was not
    // theirs.
    const planLines = prompt
      .split("\n")
      .filter((l) => /^\*\*(Free|Pro|Max) Plan\*\*/.test(l));
    expect(planLines.length).toBe(3);
    for (const line of planLines) {
      expect(
        /portfolio/i.test(line),
        `plan blurb must mention the portfolio: ${line.slice(0, 40)}`,
      ).toBe(true);
      expect(line.toLowerCase()).toContain("free");
    }
  });
});
