// @vitest-environment jsdom
/**
 * "Require approval by default" on the client (owner 2026-10-23):
 *   - the composer, batch panel and slide-out read the creator's Settings
 *     default through ONE hook, one `/api/user/profile` read per page;
 *   - every creator "Require approval before publishing" switch carries the
 *     quiet "Change default in Settings" link to that Settings row.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, renderHook, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { useRequireApprovalDefault } from "@/components/posts/use-require-approval-default";
import { ApprovalDefaultSettingsLink } from "@/components/posts/ApprovalDefaultSettingsLink";

afterEach(() => vi.unstubAllGlobals());

describe("useRequireApprovalDefault", () => {
  it("reads the creator's switch from /api/user/profile, once for every caller", async () => {
    const fetchMock = vi.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      json: async () => ({ requireApprovalByDefault: true }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const a = renderHook(() => useRequireApprovalDefault());
    const b = renderHook(() => useRequireApprovalDefault());
    await waitFor(() => expect(a.result.current).toBe(true));
    await waitFor(() => expect(b.result.current).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/user/profile");
  });
});

describe("ApprovalDefaultSettingsLink", () => {
  it("is one quiet link to the Settings row", () => {
    render(<ApprovalDefaultSettingsLink />);
    const link = screen.getByRole("link", { name: "Change default in Settings" });
    expect(link).toHaveAttribute("href", "/settings#require-approval-default");
  });
});

describe("every creator 'Require approval before publishing' switch links to Settings", () => {
  const files = [
    "components/posts/composer/NewVideoComposer.tsx",
    "components/posts/composer/BatchPostPanel.tsx",
    "components/posts/composer/BatchVideoQueue.tsx",
    "components/posts/PlannerSlideout.tsx",
  ];
  it.each(files)("%s renders one link per switch", (file) => {
    const src = readFileSync(join(process.cwd(), file), "utf8");
    // JSX label attributes only, never a comment that names the switch.
    const switches = src.match(/label=\{?[^\n]*"Require approval before publishing"/g) ?? [];
    const links = src.match(/<ApprovalDefaultSettingsLink\b/g) ?? [];
    expect(switches.length).toBeGreaterThan(0);
    expect(links.length).toBe(switches.length);
  });
});
