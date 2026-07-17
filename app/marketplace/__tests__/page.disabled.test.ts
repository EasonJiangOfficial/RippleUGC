/**
 * /marketplace route KILL SWITCH (owner directive 2026-07-17).
 *
 * The public creator discovery directory has been taken down. The page module's
 * default export must now trigger Next's notFound() so GET /marketplace renders
 * the app's 404 and the path is not reachable. This test pins that behavior: if
 * someone restores the live directory page (un-comments the original impl) this
 * suite goes RED, which is the whole point — it is the mutation-smoke target for
 * the disable.
 *
 * `next/navigation`'s notFound() is mocked to throw a sentinel (repo convention,
 * mirrors app/community-view/[communityId]/__tests__/page-authorization.test.tsx),
 * so we assert the page invokes it rather than rendering directory content.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

class NotFoundError extends Error {
  constructor() {
    super("NEXT_NOT_FOUND");
    this.name = "NotFoundError";
  }
}
const notFoundMock = vi.fn(() => {
  throw new NotFoundError();
});
vi.mock("next/navigation", () => ({
  notFound: () => notFoundMock(),
}));

import MarketplacePage from "@/app/marketplace/page";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("/marketplace route is disabled (returns 404 via notFound)", () => {
  it("the page default export calls notFound() instead of rendering the directory", () => {
    expect(() => MarketplacePage()).toThrow(NotFoundError);
    expect(notFoundMock).toHaveBeenCalledTimes(1);
  });
});
