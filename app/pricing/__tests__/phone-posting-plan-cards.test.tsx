// @vitest-environment jsdom
/**
 * ⬅️ REWRITTEN 2026-10-21. This file pinned the "phone vs non-phone posting"
 * `i` on every plan card. Boosted (phone) posting has ended (owner: *"boosted
 * posting no longer exists"*), so the spec is now its absence: no pricing
 * surface renders the phone-posting tip, and the posting note is one plain
 * sentence with no tooltip.
 */
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  DECIDE_POSTING_OPTIONS_SUMMARY,
  PostingRailsNote,
} from "@/components/pricing/PostingRailsNote";

const read = (rel: string) =>
  fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("plan cards after boosted posting ended", () => {
  it("no pricing surface renders the phone-posting tip", () => {
    expect(fs.existsSync(path.join(process.cwd(), "components/pricing/NonPhonePostingTip.tsx"))).toBe(false);
    for (const file of [
      "app/LandingClient.tsx",
      "app/pricing/page.tsx",
      "app/pricing/decide/page.tsx",
    ]) {
      const src = read(file);
      expect(src, file).not.toContain("NonPhonePostingTip");
      expect(src, file).not.toContain("phonePostingLineIndex");
    }
  });

  it("the posting note is one sentence with no tooltip", () => {
    render(<PostingRailsNote summary={DECIDE_POSTING_OPTIONS_SUMMARY} />);
    expect(screen.getByText(DECIDE_POSTING_OPTIONS_SUMMARY)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(DECIDE_POSTING_OPTIONS_SUMMARY).not.toMatch(/phone|boost|warm/i);
    expect(DECIDE_POSTING_OPTIONS_SUMMARY).toMatch(/only for editing/i);
  });
});
