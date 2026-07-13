import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { PUT } from "../route";

describe("PUT /api/creator/preferred-editor", () => {
  it("returns 410 — creator preference picking removed", async () => {
    const res = await PUT(
      new NextRequest("http://localhost/api/creator/preferred-editor", { method: "PUT" }),
      undefined,
    );
    expect(res.status).toBe(410);
    const body = await res.json();
    expect(body.error).toMatch(/no longer supported/i);
  });
});
