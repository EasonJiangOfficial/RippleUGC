/**
 * The account-list sentences every compose surface shares never tell a
 * creator to pick Boosted or use a partner's accounts (owner 2026-10-21:
 * "boosted posting no longer exists").
 */
import { describe, expect, it } from "vitest";
import { emptyRailNotice, noAccountsSelectedNotice, railSwitchNotice } from "@/components/posts/PostRailChoice";

const BOOSTED = /boosted|partner/i;

describe("rail notices", () => {
  it.each(["NORMAL", "BOOSTED"] as const)("an empty %s list asks for the creator's own account, never Boosted", (rail) => {
    const sentence = noAccountsSelectedNotice({ rail, railEmpty: true });
    expect(sentence).toBe(emptyRailNotice());
    expect(sentence).toContain("connect one");
    expect(sentence).not.toMatch(BOOSTED);
  });

  it("the switch notice names only the creator's own accounts", () => {
    expect(railSwitchNotice()).not.toMatch(BOOSTED);
  });

  it("with accounts on screen it asks for a pick", () => {
    expect(noAccountsSelectedNotice({ rail: null, railEmpty: true })).toBe("Select at least one account to schedule this post.");
  });
});
