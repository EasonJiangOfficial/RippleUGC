import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";

const source = readFileSync(
  join(process.cwd(), "components/posts/InspirationPickerPanel.tsx"),
  "utf8",
);

describe("InspirationPickerPanel upgrade link", () => {
  it("points the Pro upgrade CTA at Settings, not the dead /billing route", () => {
    expect(source).toContain("PLAN_BILLING_HREF");
    expect(source).toContain('href={PLAN_BILLING_HREF}');
    expect(source).not.toContain('href="/billing"');
    expect(PLAN_BILLING_HREF).toBe("/settings");
  });
});
