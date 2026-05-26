/**
 * Tests for components/posts/EmptyStatusRow.tsx — phase-keyed empty
 * placeholder + footer affordance.
 */
import { describe, it, expect } from "vitest";
import {
  emptyStatusRowLabel,
  emptyStatusRowAriaLabel,
} from "@/components/posts/EmptyStatusRow";

describe("emptyStatusRowLabel", () => {
  it("empty variant says 'Add your first post'", () => {
    expect(emptyStatusRowLabel("FILMING", "empty")).toBe("Add your first post");
    expect(emptyStatusRowLabel("POSTED", "empty")).toBe("Add your first post");
  });
  it("footer variant says 'Add a new post'", () => {
    expect(emptyStatusRowLabel("NOT_STARTED", "footer")).toBe("Add a new post");
    expect(emptyStatusRowLabel("EDITING", "footer")).toBe("Add a new post");
  });
});

describe("emptyStatusRowAriaLabel", () => {
  it("names the phase section for screen readers", () => {
    expect(emptyStatusRowAriaLabel("FILMING")).toBe(
      "Add new post in Filming section",
    );
    expect(emptyStatusRowAriaLabel("POSTED")).toBe(
      "Add new post in Posted section",
    );
  });
});
