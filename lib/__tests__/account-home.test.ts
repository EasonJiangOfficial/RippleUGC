import { describe, it, expect } from "vitest";
import { resolveAccountHomePath, resolveLoginRedirect } from "@/lib/account-home";

describe("resolveAccountHomePath", () => {
  it("routes BRAND org accounts to brand or community dashboards", () => {
    expect(
      resolveAccountHomePath({ role: "BRAND", orgType: "BRAND" }),
    ).toBe("/brand/dashboard");
    expect(
      resolveAccountHomePath({ role: "BRAND", orgType: "COMMUNITY" }),
    ).toBe("/community/dashboard");
  });

  it("routes VA staff to /va/dashboard before coaching-account logic", () => {
    expect(
      resolveAccountHomePath({
        role: "CREATOR",
        isCoachingAccount: true,
        teamMemberships: [{ role: "VA", orgType: "BRAND" }],
      }),
    ).toBe("/va/dashboard");
  });

  it("routes EDITOR staff to /editor/dashboard", () => {
    expect(
      resolveAccountHomePath({
        role: "CREATOR",
        teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
      }),
    ).toBe("/editor/dashboard");
  });

  it("routes coaching accounts to their org dashboard", () => {
    expect(
      resolveAccountHomePath({
        role: "CREATOR",
        isCoachingAccount: true,
        teamMemberships: [{ role: "MANAGER", orgType: "COMMUNITY" }],
      }),
    ).toBe("/community/dashboard");
  });

  it("defaults creators to /posts/create (Auto Poster)", () => {
    expect(resolveAccountHomePath({ role: "CREATOR" })).toBe("/posts/create");
  });
});

describe("resolveLoginRedirect", () => {
  // The ONE rule shared by app/login/page.tsx's post-credential redirect and
  // the already-signed-in guard in middleware.ts — pinned here so a future
  // edit to either call site can't silently drift from the other.

  it("lands a VA on the bare /va root, unconditionally ignoring callbackUrl", () => {
    const va = {
      role: "CREATOR",
      teamMemberships: [{ role: "VA", orgType: "BRAND" }],
    };
    expect(resolveLoginRedirect(va, null)).toBe("/va");
    expect(resolveLoginRedirect(va, "/dashboard")).toBe("/va");
  });

  it("lands an editor on the bare /editor root, unconditionally ignoring callbackUrl", () => {
    const editor = {
      role: "CREATOR",
      teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
    };
    expect(resolveLoginRedirect(editor, null)).toBe("/editor");
    expect(resolveLoginRedirect(editor, "/dashboard")).toBe("/editor");
  });

  it("routes a BRAND org account to its brand or community dashboard", () => {
    expect(
      resolveLoginRedirect({ role: "BRAND", orgType: "BRAND" }, null),
    ).toBe("/brand/dashboard");
    expect(
      resolveLoginRedirect({ role: "BRAND", orgType: "COMMUNITY" }, null),
    ).toBe("/community/dashboard");
  });

  it("routes a coaching account to its org dashboard with no callbackUrl", () => {
    expect(
      resolveLoginRedirect(
        {
          role: "CREATOR",
          isCoachingAccount: true,
          teamMemberships: [{ role: "MANAGER", orgType: "COMMUNITY" }],
        },
        null,
      ),
    ).toBe("/community/dashboard");
  });

  it("defaults a plain creator session to /posts/create with no callbackUrl", () => {
    expect(resolveLoginRedirect({ role: "CREATOR" }, null)).toBe(
      "/posts/create",
    );
    expect(resolveLoginRedirect(undefined, null)).toBe("/posts/create");
  });

  it("honors a validated internal callbackUrl over the account-home default", () => {
    expect(resolveLoginRedirect({ role: "CREATOR" }, "/settings")).toBe(
      "/settings",
    );
  });

  it("falls back an open-redirect callbackUrl payload to /posts/create", () => {
    expect(
      resolveLoginRedirect({ role: "CREATOR" }, "https://evil.com"),
    ).toBe("/posts/create");
    expect(resolveLoginRedirect({ role: "CREATOR" }, "//evil.com")).toBe(
      "/posts/create",
    );
  });
});
