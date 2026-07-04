import { describe, it, expect } from "vitest";
import {
  createTagSchema,
  updateTagSchema,
  assignTagTargetSchema,
} from "@/lib/refresh/tag-schemas";

describe("createTagSchema", () => {
  it("accepts name with optional color", () => {
    const r = createTagSchema.safeParse({ name: "Competitors", color: "#3B82F6" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.name).toBe("Competitors");
  });

  it("trims tag name", () => {
    const r = createTagSchema.safeParse({ name: "  Niche  " });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.name).toBe("Niche");
  });

  it("rejects empty name", () => {
    expect(createTagSchema.safeParse({ name: "" }).success).toBe(false);
  });

  it("rejects invalid color", () => {
    expect(createTagSchema.safeParse({ name: "X", color: "blue" }).success).toBe(false);
  });
});

describe("updateTagSchema", () => {
  it("requires at least one field", () => {
    expect(updateTagSchema.safeParse({}).success).toBe(false);
  });

  it("accepts color null to clear", () => {
    const r = updateTagSchema.safeParse({ color: null });
    expect(r.success).toBe(true);
  });
});

describe("assignTagTargetSchema", () => {
  it("accepts publicCreatorId", () => {
    const r = assignTagTargetSchema.safeParse({ publicCreatorId: "pc-1" });
    expect(r.success).toBe(true);
  });

  it("rejects when neither id is provided", () => {
    expect(assignTagTargetSchema.safeParse({}).success).toBe(false);
  });
});
