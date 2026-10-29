// @vitest-environment jsdom
/**
 * The landing FAQ: every question renders, the accordion toggles, the
 * FAQPage JSON-LD is the visible copy, and the copy tells the truth.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, afterEach, beforeAll } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import LandingFaq from "../LandingFaq";
import { landingFaqJsonLd, LANDING_FAQ_GROUPS, resolveLandingFaq } from "@/lib/landing/faq";
import { landingFaq } from "@/lib/i18n/en/landing/faq";
import { translatorFor } from "@/lib/i18n/catalogue";
import { EDITOR_CLAIM_WINDOW_NOTE, EDITOR_DELIVERY_PROMISE } from "@/lib/editor/windows";

beforeAll(() => {
  // jsdom has no IntersectionObserver; the edge loop only needs it to exist.
  globalThis.IntersectionObserver ??= class {
    observe() {}
    disconnect() {}
    unobserve() {}
    takeRecords() { return []; }
  } as unknown as typeof IntersectionObserver;
});
afterEach(cleanup);

const english = resolveLandingFaq(translatorFor("en", "landing"));

describe("LandingFaq", () => {
  it("renders every question in the list, and only those", () => {
    render(<LandingFaq />);
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(english.map((e) => e.question));
    expect(english.length).toBeGreaterThanOrEqual(8);
    expect(english.length).toBeLessThanOrEqual(12);
  });

  it("toggles one item open and closed, and allows several open at once", () => {
    render(<LandingFaq />);
    const warmup = document.getElementById("faq-q-posting-how")!;
    const editing = document.getElementById("faq-q-editing-time")!;
    const panel = document.getElementById("faq-a-posting-how")!;
    expect(warmup.getAttribute("aria-expanded")).toBe("false");
    expect(warmup.getAttribute("aria-controls")).toBe("faq-a-posting-how");
    expect(panel.hasAttribute("inert")).toBe(true);

    fireEvent.click(warmup);
    expect(warmup.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hasAttribute("inert")).toBe(false);

    fireEvent.click(editing);
    expect(editing.getAttribute("aria-expanded")).toBe("true");
    expect(warmup.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(warmup);
    expect(warmup.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hasAttribute("inert")).toBe(true);
  });
});

describe("FAQPage JSON-LD", () => {
  it("is built from the same questions and answers the page shows", () => {
    render(<LandingFaq />);
    const ld = landingFaqJsonLd();
    expect(ld["@type"]).toBe("FAQPage");
    const visibleQ = screen.getAllByRole("button").map((b) => b.textContent);
    const visibleA = [...document.querySelectorAll('[role="region"]')].map((r) => r.textContent);
    expect(ld.mainEntity.map((q) => q.name)).toEqual(visibleQ);
    expect(ld.mainEntity.map((q) => q.acceptedAnswer.text)).toEqual(visibleA);
  });

  it("is mounted by the landing page beside the product markup, nonce and all", () => {
    const page = readFileSync(join(process.cwd(), "app/page.tsx"), "utf8");
    expect(page).toContain("<FaqJsonLd />");
    const src = readFileSync(join(process.cwd(), "components/seo/FaqJsonLd.tsx"), "utf8");
    expect(src).toContain('get("x-nonce")');
    expect(src).toContain("nonce={nonce}");
  });
});

describe("the copy", () => {
  const values = Object.values(landingFaq);

  it("states the editor clocks exactly as the editor module does", () => {
    const edit = english.find((e) => e.question === landingFaq["faq.editing.time.q"])!;
    expect(edit.answer).toBe(`${EDITOR_DELIVERY_PROMISE} ${EDITOR_CLAIM_WINDOW_NOTE}`);
  });

  it("types no enforced number: every digit is a token (AES-256-GCM is a name)", () => {
    for (const v of values) expect(v.replace("AES-256-GCM", "")).not.toMatch(/\d/);
  });

  it("uses the owner's vocabulary and describes no bot warmup", () => {
    for (const v of values) {
      expect(v).not.toMatch(/premium|boosted campaign|\bbots?\b|—/i);
    }
  });

  // ⬅️ 2026-10-21: boosted posting has ended, so the FAQ explains no warm-up
  // and no boosted posting, and quotes no plan price. The "no Lite tier" half
  // is withdrawn by the 2026-10-23 ruling ("make sure lite plan is still a
  // thing"): Lite is one of the three plans again.
  it("describes no boosted posting and no warm-up", () => {
    for (const v of values) expect(v).not.toMatch(/boost|warm|phone/i);
    for (const { answer } of english) expect(answer).not.toMatch(/\$\d/);
  });

  it("covers every group the brief names", () => {
    expect(LANDING_FAQ_GROUPS.map((g) => g.id)).toEqual([
      "start",
      "posting",
      "editing",
      "plans",
      "accounts",
    ]);
  });
});

describe("placement", () => {
  it("sits once, directly above the footer", () => {
    const src = readFileSync(join(process.cwd(), "app/LandingClient.tsx"), "utf8");
    expect(src.match(/<LandingFaq \/>/g)).toHaveLength(1);
    const between = src.slice(src.indexOf("<LandingFaq />") + "<LandingFaq />".length, src.indexOf("<footer"));
    expect(between).not.toMatch(/<(section|div|[A-Z]\w+)[\s>]/);
  });
});
