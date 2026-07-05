import { describe, it, expect } from "vitest";
import { adminActAsWorkspaceRedirect } from "@/lib/admin/act-as-routing";

describe("adminActAsWorkspaceRedirect", () => {
  it("sends an EDITOR target off the creator dashboard", () => {
    const target = {
      role: "CREATOR",
      teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
    };
    expect(adminActAsWorkspaceRedirect("/dashboard", target)).toBe(
      "/editor/dashboard",
    );
    expect(adminActAsWorkspaceRedirect("/editor/overall", target)).toBeNull();
  });

  it("sends a VA target off the creator dashboard", () => {
    const target = {
      role: "CREATOR",
      teamMemberships: [{ role: "VA", orgType: "BRAND" }],
    };
    expect(adminActAsWorkspaceRedirect("/dashboard", target)).toBe(
      "/va/dashboard",
    );
    expect(adminActAsWorkspaceRedirect("/va/overall", target)).toBeNull();
  });

  it("keeps a creator target on /dashboard", () => {
    const target = { role: "CREATOR" };
    expect(adminActAsWorkspaceRedirect("/dashboard", target)).toBeNull();
  });
});
