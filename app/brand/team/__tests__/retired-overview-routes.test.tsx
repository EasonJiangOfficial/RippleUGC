/**
 * /{brand,community}/team/{editors,va} REDIRECT — they must not 404.
 *
 * Both are linked from elsewhere in the app and people have them bookmarked, so
 * the merge keeps them as redirect stubs (the shape app/editor/overall/page.tsx
 * already established) rather than deleting the routes. Each lands on the tab
 * that now carries its content, not on the bare Team page.
 *
 * The per-person DETAIL routes underneath them are NOT redirects — they are the
 * pages the overview grids link at, and this file pins that they still export a
 * real component so a later cleanup cannot fold them in by mistake.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const redirect = vi.fn();
vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirect(url),
}));

import BrandEditors from "@/app/brand/team/editors/page";
import BrandVa from "@/app/brand/team/va/page";
import CommunityEditors from "@/app/community/team/editors/page";
import CommunityVa from "@/app/community/team/va/page";
import BrandEditorDetail from "@/app/brand/team/editors/[editorId]/page";
import BrandVaDetail from "@/app/brand/team/va/[vaId]/page";
import CommunityEditorDetail from "@/app/community/team/editors/[editorId]/page";
import CommunityVaDetail from "@/app/community/team/va/[vaId]/page";

beforeEach(() => redirect.mockClear());

describe("the two retired overview routes redirect, per org kind", () => {
  it.each([
    [BrandEditors, "/brand/team?tab=editors"],
    [BrandVa, "/brand/team?tab=vas"],
    [CommunityEditors, "/community/team?tab=editors"],
    [CommunityVa, "/community/team?tab=vas"],
  ])("deep-links to %#", (Page, target) => {
    (Page as () => unknown)();
    expect(redirect).toHaveBeenCalledWith(target);
  });
});

describe("the per-person detail routes are KEPT, not folded in", () => {
  it.each([
    ["brand editor", BrandEditorDetail],
    ["brand VA", BrandVaDetail],
    ["community editor", CommunityEditorDetail],
    ["community VA", CommunityVaDetail],
  ])("%s detail is still a real page", (_label, Page) => {
    expect(typeof Page).toBe("function");
    expect(redirect).not.toHaveBeenCalled();
  });
});
