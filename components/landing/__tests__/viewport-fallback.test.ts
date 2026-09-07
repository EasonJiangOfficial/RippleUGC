import fs from "node:fs";
import path from "node:path";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

describe("landing viewport compatibility", () => {
  it("emits unconditional vh sizes and svh upgrades through a real Tailwind compile", async () => {
    const files = [
      "components/landing/BrandRibbon.tsx",
      "components/landing/CheckerFlip.tsx",
      "components/landing/HallOfFame.tsx",
      "components/landing/HeroRivers.tsx",
      "components/landing/StatementWaves.tsx",
      "components/landing/Testimonials.tsx",
      "components/landing/WordStack.tsx",
    ];
    const source = files.map(read).join("\n");
    const result = await postcss([
      tailwindcss({
        content: [{ raw: source, extension: "tsx" }],
        corePlugins: { preflight: false },
      }),
    ]).process("@tailwind utilities;", { from: undefined });

    const declarations: Array<{
      prop: string;
      value: string;
      atRules: string[];
    }> = [];
    result.root.walkDecls((decl) => {
      const atRules: string[] = [];
      let parent = decl.parent?.parent;
      while (parent) {
        if (parent.type === "atrule") atRules.push(parent.name + " " + parent.params);
        parent = parent.parent;
      }
      declarations.push({ prop: decl.prop, value: decl.value, atRules });
    });

    expect(declarations).toContainEqual({
      prop: "height",
      value: "calc(100vh - var(--nav-height))",
      atRules: [],
    });
    expect(declarations).toContainEqual({
      prop: "height",
      value: "calc(100svh - var(--nav-height))",
      atRules: ["supports (height:1svh)"],
    });
    expect(declarations).toContainEqual({
      prop: "height",
      value: "auto",
      atRules: ["supports (height:1svh)", "media (min-width: 768px)"],
    });
    expect(declarations).toContainEqual({
      prop: "padding-bottom",
      value: "6svh",
      atRules: ["supports (height:1svh)", "media (min-width: 768px)"],
    });
  });

  it("covers every inline svh dimension with its exact legacy fallback", () => {
    const css = read("app/globals.css");
    const required = [
      "[data-brand-ribbon]",
      "height: 300vh !important",
      "[data-brand-ribbon][data-reduced-motion]",
      "height: 100vh !important",
      "[data-landing-vh-section]",
      "height: 720vh !important",
      "[data-statement-progress]",
      "height: 360vh !important",
      "[data-landing-vh-track]",
      "height: 1100vh !important",
      "[data-landing-anchor][data-viewport-anchor]",
      "[data-feature-cards-track][data-measured]",
      "[data-earnings-stage]",
    ];
    for (const fragment of required) expect(css).toContain(fragment);

    expect(read("components/landing/BrandRibbon.tsx")).toContain(
      "data-reduced-motion={reduced",
    );
    expect(read("components/landing/CheckerFlip.tsx")).toContain(
      "data-static-frame={staticFrame",
    );
    expect(read("components/landing/FeatureCards.tsx")).toContain(
      "data-feature-cards-track",
    );
    expect(read("components/landing/WordStack.tsx")).toContain(
      "--landing-anchor-vh",
    );
    expect(read("components/pricing/EarningsFlow.tsx")).toContain(
      "data-earnings-stage",
    );
  });

  it("does not use CSS typed multiplication in the legacy-browser path", () => {
    const files = [
      "app/globals.css",
      "components/landing/BrandRibbon.tsx",
      "components/landing/CheckerFlip.tsx",
      "components/landing/FeatureCards.tsx",
      "components/landing/HallOfFame.tsx",
      "components/landing/HeroRivers.tsx",
      "components/landing/StatementWaves.tsx",
      "components/landing/Testimonials.tsx",
      "components/landing/WordStack.tsx",
      "components/pricing/EarningsFlow.tsx",
    ];
    const source = files.map(read).join("\n");
    expect(source).not.toMatch(/calc\([^)]*\d+\s*\*\s*var\(--landing-vh\)/);
  });
});
