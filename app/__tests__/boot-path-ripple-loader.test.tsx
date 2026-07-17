// @vitest-environment jsdom
/**
 * Boot-path pre-loader — item 1 of the redesign finishing round.
 *
 * The owner saw a generic blue-arc spinner BEFORE the RippleLoader appeared
 * on initial load. Recon traced it to FOUR places that painted a spinner
 * ahead of (or instead of) RippleLoader in the boot path:
 *   - app/loading.tsx              — root Suspense fallback (hand-rolled
 *                                     `border-t-blue-600 ... animate-spin`
 *                                     div, the exact "blue arc around a
 *                                     white circle" idiom)
 *   - components/layout/AppLayout.tsx  — `status === "loading"` NextAuth gate
 *   - components/layout/TrialGate.tsx  — plan-check gate
 *   - components/layout/ReconcileGate.tsx — downgrade-reconcile gate
 * All four rendered `<Spinner size="lg" />` (components/ui/Spinner, itself a
 * `border-t-blue-600` rotating-arc idiom) or the raw div, chained in front of
 * whatever RippleLoader the destination page itself would show — two
 * different loading experiences back to back. All four now render
 * `<RippleLoader variant="drop" />` instead, so there is exactly ONE loading
 * experience across the whole boot chain.
 *
 * Two kinds of check:
 *  1. A rendering test on app/loading.tsx (the actual first-paint path) —
 *     RippleLoader renders, the old raw spinner markup does not.
 *  2. A source-scan regression test (mirrors
 *     __tests__/components/redesign-w3-glasscard-retired.test.ts) over all
 *     four boot-path files — a reintroduced `components/ui/Spinner` import,
 *     or the raw `border-t-blue-600 ... animate-spin` idiom, in ANY of them
 *     turns this red immediately.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { render, screen } from "@testing-library/react";

import Loading from "@/app/loading";

const BOOT_PATH_FILES = [
  "app/loading.tsx",
  "components/layout/AppLayout.tsx",
  "components/layout/TrialGate.tsx",
  "components/layout/ReconcileGate.tsx",
] as const;

describe("Boot path — root Suspense fallback renders RippleLoader, not the old spinner", () => {
  it("app/loading.tsx renders the full-screen RippleLoader", () => {
    render(<Loading />);
    const loader = screen.getByTestId("ripple-loader");
    expect(loader).toHaveAttribute("data-variant", "drop");
  });

  it("app/loading.tsx does not render the old blue-arc spinner markup", () => {
    const { container } = render(<Loading />);
    // The retired idiom: a bare div with a rotating blue-top border arc.
    expect(container.querySelector(".animate-spin")).toBeNull();
    expect(container.innerHTML).not.toMatch(/border-t-blue-600/);
  });
});

describe("Boot path — no file still imports/renders the retired Spinner", () => {
  it.each(BOOT_PATH_FILES)("%s no longer imports components/ui/Spinner", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).not.toMatch(/components\/ui\/Spinner/);
    expect(source).not.toMatch(/<Spinner\b/);
  });

  it.each(BOOT_PATH_FILES)("%s does not contain the raw blue-arc spinner idiom", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).not.toMatch(/border-t-blue-600/);
    expect(source).not.toMatch(/animate-spin/);
  });

  it.each(BOOT_PATH_FILES)("%s uses RippleLoader for its loading UI", (relPath) => {
    const source = readFileSync(path.resolve(process.cwd(), relPath), "utf8");
    expect(source).toMatch(/@\/components\/shadcn\/ripple-loader/);
    expect(source).toMatch(/RippleLoader/);
  });
});
