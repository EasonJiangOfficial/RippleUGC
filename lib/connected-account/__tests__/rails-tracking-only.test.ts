/**
 * A tracking-only account (provider PUBLIC_HANDLE, added by username) matches
 * NEITHER posting rail, and is refused by the token predicate whatever its
 * provider says.
 */
import { describe, it, expect } from "vitest";
import {
  PUBLIC_HANDLE_PROVIDER,
  PARTNER_PROVIDER,
  TRACKING_ONLY_CODE,
  accountMatchesRail,
  hasApiRail,
  isPublicHandleAccount,
  isTrackingOnlyAccount,
  trackingOnlyPostingMessage,
  trackingOnlyRefusal,
} from "@/lib/connected-account/rails";

/** The D7 row shape exactly. */
const handleRow = {
  id: "acc-handle",
  platform: "INSTAGRAM",
  provider: PUBLIC_HANDLE_PROVIDER,
  username: "maya.posts",
  accessToken: "",
};

describe("accountMatchesRail", () => {
  it("hides a PUBLIC_HANDLE row on BOTH rails", () => {
    expect(accountMatchesRail(handleRow, "NORMAL")).toBe(false);
    expect(accountMatchesRail(handleRow, "BOOSTED")).toBe(false);
  });

  it("leaves login and partner rows exactly as before", () => {
    expect(accountMatchesRail({ provider: "POST_FOR_ME" }, "NORMAL")).toBe(true);
    expect(accountMatchesRail({ provider: "POST_FOR_ME" }, "BOOSTED")).toBe(false);
    expect(accountMatchesRail({ provider: PARTNER_PROVIDER }, "BOOSTED")).toBe(true);
    expect(accountMatchesRail({ provider: PARTNER_PROVIDER }, "NORMAL")).toBe(false);
    expect(accountMatchesRail({}, "NORMAL")).toBe(true);
  });
});

describe("the tracking-only predicates", () => {
  it("mark PUBLIC_HANDLE rows only — never PARTNER or a login row", () => {
    expect(isPublicHandleAccount(handleRow)).toBe(true);
    expect(isTrackingOnlyAccount(handleRow)).toBe(true);
    expect(isTrackingOnlyAccount({ provider: PARTNER_PROVIDER })).toBe(false);
    expect(isTrackingOnlyAccount({ provider: "META_DIRECT" })).toBe(false);
    expect(isTrackingOnlyAccount({ provider: null })).toBe(false);
  });

  it("safety stays on the token: the row has no API rail", () => {
    expect(hasApiRail(handleRow)).toBe(false);
  });
});

describe("the posting refusal", () => {
  it("names the handle and says to log in", () => {
    expect(trackingOnlyPostingMessage(["maya.posts"])).toBe(
      "@maya.posts is tracking only. Log in to this account on the Accounts page to post from Ripple.",
    );
  });

  it("speaks in the plural for two, and never doubles an @", () => {
    expect(trackingOnlyPostingMessage(["@a", "b"])).toBe(
      "@a, @b are tracking only. Log in to these accounts on the Accounts page to post from Ripple.",
    );
  });

  it("is null when no account is tracking-only", () => {
    expect(trackingOnlyRefusal([{ provider: PARTNER_PROVIDER, username: "p" }])).toBeNull();
  });

  it("picks out only the tracking-only accounts", () => {
    expect(
      trackingOnlyRefusal([
        { provider: PARTNER_PROVIDER, username: "partner" },
        { provider: PUBLIC_HANDLE_PROVIDER, username: "maya.posts" },
      ]),
    ).toEqual({
      code: TRACKING_ONLY_CODE,
      error: trackingOnlyPostingMessage(["maya.posts"]),
    });
  });
});
