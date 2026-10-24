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

import * as approvalDefault from "@/components/posts/use-require-approval-default";
import { useRequireApprovalDefault } from "@/components/posts/use-require-approval-default";
import { ApprovalDefaultSettingsLink } from "@/components/posts/ApprovalDefaultSettingsLink";

afterEach(() => {
  vi.unstubAllGlobals();
  approvalDefault.resetRequireApprovalDefault?.();
});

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

describe("an unread default is UNKNOWN, never OFF", () => {
  it("a refused profile read is not cached as OFF; the next caller retries", async () => {
    let call = 0;
    const fetchMock = vi.fn(async (_url: string) => {
      call += 1;
      return call === 1
        ? { ok: false, status: 500, json: async () => ({ error: "boom" }) }
        : { ok: true, status: 200, json: async () => ({ requireApprovalByDefault: true }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    const first = renderHook(() => useRequireApprovalDefault());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // Give the refused read time to settle; it must not publish `false`.
    await new Promise((r) => setTimeout(r, 0));
    expect(first.result.current).toBeNull();
    const second = renderHook(() => useRequireApprovalDefault());
    await waitFor(() => expect(second.result.current).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a new post sends nothing until the creator or Settings decides", () => {
    expect(approvalDefault.newPostApprovalToSend(false, false, null)).toBeUndefined();
    expect(approvalDefault.newPostApprovalToSend(true, true, null)).toBe(true);
    expect(approvalDefault.newPostApprovalToSend(false, false, true)).toBe(false);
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
