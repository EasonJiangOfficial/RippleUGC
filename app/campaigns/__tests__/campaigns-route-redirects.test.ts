/**
 * /campaigns route contract.
 *
 * This route was briefly a thin redirect into `/posts/create?tab=campaigns`.
 * The Auto Poster redesign cut that tab — §4 keeps only `New video` and
 * `Planner`, because "Campaigns / Accounts are two DIFFERENT OBJECTS" and
 * putting them beside two views of the same posts "teaches the user nothing
 * about how the product is shaped".
 *
 * So the route renders `CampaignsPageContent` directly again. The assertion
 * flipped rather than being deleted: a redirect here would now dangle, and
 * that is the regression this guards.
 *
 * Deep links are preserved either way: /campaigns/join, /campaigns/new and
 * /campaigns/[id] are separate routes.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

describe("/campaigns renders the campaigns page, it does not redirect", () => {
  it("does not redirect into the Auto Poster", () => {
    // Strip comments first: the file's own doc comment explains the history
    // ("this was briefly a redirect to ?tab=campaigns"), and prose about a
    // retired behaviour is not that behaviour.
    const code = readFileSync(join(__dirname, "..", "page.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/redirect\(/);
    expect(code).not.toMatch(/tab=campaigns/);
  });

  it("renders CampaignsPageContent", () => {
    const source = readFileSync(join(__dirname, "..", "page.tsx"), "utf8");
    expect(source).toMatch(/CampaignsPageContent/);
    expect(source).toMatch(/@\/components\/campaigns\/CampaignsPageContent/);
  });

  it("deep-link routes still exist as separate pages (join / new / [id])", () => {
    const root = join(__dirname, "..");
    expect(existsSync(join(root, "join", "page.tsx"))).toBe(true);
    expect(existsSync(join(root, "new", "page.tsx"))).toBe(true);
    expect(existsSync(join(root, "[id]", "page.tsx"))).toBe(true);
  });
});
