// @vitest-environment jsdom
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { NonPhonePostingTip } from "@/components/pricing/NonPhonePostingTip";
import { EditorLocaleProvider } from "@/lib/i18n/useEditorLocale";
import {
  PLAN_CARD_LINES,
  phonePostingLineIndex,
  SOLD_TIERS,
} from "@/lib/pricing-display";
import { PLAN_RAILS_SUMMARY } from "@/lib/plan-features";

describe("phone posting on plan cards", () => {
  it("names phone posting once on every plan's inclusion or exclusion rows", () => {
    for (const tier of SOLD_TIERS) {
      const rows = [...PLAN_CARD_LINES[tier].get, ...PLAN_CARD_LINES[tier].not];
      expect(rows.filter((row) => /phone post/i.test(row)), tier).toHaveLength(1);
    }

    expect(phonePostingLineIndex("lite", "not")).toBeGreaterThanOrEqual(0);
    expect(phonePostingLineIndex("pro", "get")).toBeGreaterThanOrEqual(0);
    expect(phonePostingLineIndex("max", "get")).toBeGreaterThanOrEqual(0);
  });

  it("uses the same shared rows and tooltip index on decide and landing cards", () => {
    const root = process.cwd();
    const decide = fs.readFileSync(path.join(root, "app/pricing/decide/page.tsx"), "utf8");
    const landing = fs.readFileSync(path.join(root, "app/LandingClient.tsx"), "utf8");

    expect(decide).toContain("PLAN_CARD_LINES[c.key].get.map");
    expect(decide).toContain('phonePostingLineIndex(c.key, "get")');
    expect(decide).toContain('phonePostingLineIndex(c.key, "not")');
    expect(landing).toContain('phonePostingLineIndex(card.key, "get")');
    expect(landing).toContain('phonePostingLineIndex(card.key, "not")');
  });

  it("opens the normal-posting explanation on keyboard focus", async () => {
    render(<NonPhonePostingTip />);
    const trigger = screen.getByRole("button", {
      name: "About phone vs non-phone posting",
    });

    fireEvent.focus(trigger);

    expect(await screen.findByRole("tooltip")).toHaveTextContent(PLAN_RAILS_SUMMARY);
    expect(PLAN_RAILS_SUMMARY).toMatch(/non-phone posting is free on every plan/i);
  });

  it("localizes the explanation on a non-English plan card", async () => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) =>
          key === "ripple.editor.locale" ? "id" : null,
        setItem: () => undefined,
      },
    });
    render(
      <EditorLocaleProvider persist={false}>
        <NonPhonePostingTip />
      </EditorLocaleProvider>,
    );

    const trigger = await screen.findByRole("button", {
      name: "Tentang posting dengan dan tanpa ponsel",
    });
    fireEvent.focus(trigger);

    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Posting otomatis gratis di semua paket",
    );
    expect(screen.getByRole("tooltip")).not.toHaveTextContent(PLAN_RAILS_SUMMARY);
  });
});
