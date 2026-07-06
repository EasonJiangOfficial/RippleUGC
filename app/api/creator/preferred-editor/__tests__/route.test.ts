import { describe, it, expect } from "vitest";
import { PUT } from "../route";

describe("PUT /api/creator/preferred-editor", () => {
  it("returns 410 — creator preference picking removed", async () => {
    const res = await PUT();
    expect(res.status).toBe(410);
    const body = await res.json();
    expect(body.error).toMatch(/no longer supported/i);
  });
});
