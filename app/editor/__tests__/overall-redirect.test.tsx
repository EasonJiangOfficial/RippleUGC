/**
 * /editor/overall — retired 2026-08-14, must still resolve as a redirect
 * to /editor/dashboard rather than 404ing (a saved link, an old
 * notification, or a bookmark must not break).
 */
import { describe, it, expect, vi } from "vitest";

const redirect = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ redirect }));

import EditorOverallPage from "../overall/page";

describe("/editor/overall", () => {
  it("redirects to /editor/dashboard", () => {
    EditorOverallPage();
    expect(redirect).toHaveBeenCalledWith("/editor/dashboard");
  });
});
