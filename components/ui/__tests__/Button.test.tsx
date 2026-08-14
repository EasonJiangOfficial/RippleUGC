// @vitest-environment jsdom
/**
 * Button — the app's shared control primitive (330 call sites, 260 of them
 * `size="sm"`), and until this lane the single largest violation of the V2
 * type scale in the tree.
 *
 * OWNER, 2026-08-08, looking at /dashboard: "I dont like the sizing on desktop
 * compared to the title and subtitle."
 *
 * The cause was not the page. `sizes` read
 *
 *     sm: "h-9 px-4 text-sm"   md: "h-11 px-6 text-base"   lg: "h-14 px-8 text-lg"
 *
 * — Tailwind's DEFAULT 14 / 16 / 18px. On this project's scale
 * (heading-3 18 > body 14 > body-sm 13 > control 12 > micro 11) that is
 * body, above-body and HEADING size. So every button in the app rendered its
 * label at or above the size of the content it acts on, which is precisely the
 * "competes with the title" the owner saw.
 *
 * This file owns the ladder. The type is fixed at `control` for every size —
 * prominence is carried by fill, height and padding, and the scale has exactly
 * one step for a control label.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Button } from "@/components/ui/Button";

afterEach(cleanup);

const cls = (name: string) =>
  screen.getByRole("button", { name }).className;

describe("Button — the size ladder sits on the semantic type scale", () => {
  it("sets EVERY size at `text-control`, never a raw Tailwind size", () => {
    render(
      <>
        <Button size="sm">a</Button>
        <Button size="md">b</Button>
        <Button size="lg">c</Button>
        <Button size="icon" aria-label="d" />
      </>,
    );
    for (const name of ["a", "b", "c", "d"]) {
      expect(cls(name), `size for ${name}`).toContain("text-control");
      // The exact tokens that shipped the defect.
      expect(cls(name)).not.toMatch(/\btext-(sm|base|lg|xl)(?![\w-])/);
      // …and nothing at a CONTENT step either.
      expect(cls(name)).not.toMatch(
        /\btext-(body|body-sm|heading-1|heading-2|heading-3|display-1|display-2)(?![\w-])/,
      );
    }
  });

  it("brings the geometry down WITH the type — 32 / 36 / 44px", () => {
    // Scaling type without touching space is why the sidebar lane's first cut
    // looked wrong: a 12px label in a 56px box is a label swimming in a box.
    render(
      <>
        <Button size="sm">a</Button>
        <Button size="md">b</Button>
        <Button size="lg">c</Button>
        <Button size="icon" aria-label="d" />
      </>,
    );
    expect(cls("a")).toContain("h-8");
    expect(cls("a")).toContain("px-3");
    expect(cls("b")).toContain("h-9");
    expect(cls("b")).toContain("px-4");
    expect(cls("c")).toContain("h-11");
    expect(cls("c")).toContain("px-6");
    // icon tracks `md`, so an icon button lines up beside a default button.
    expect(cls("d")).toContain("h-9");
    expect(cls("d")).toContain("w-9");
  });

  it("keeps the ladder strictly ascending — sm < md < lg", () => {
    render(
      <>
        <Button size="sm">a</Button>
        <Button size="md">b</Button>
        <Button size="lg">c</Button>
      </>,
    );
    const h = (name: string) =>
      Number(/\bh-(\d+)\b/.exec(cls(name))![1]);
    const px = (name: string) =>
      Number(/\bpx-(\d+)\b/.exec(cls(name))![1]);
    expect(h("a")).toBeLessThan(h("b"));
    expect(h("b")).toBeLessThan(h("c"));
    expect(px("a")).toBeLessThan(px("b"));
    expect(px("b")).toBeLessThan(px("c"));
  });

  it("defaults to `md` when no size is given (89 call sites rely on it)", () => {
    render(<Button>x</Button>);
    expect(cls("x")).toContain("h-9");
    expect(cls("x")).toContain("text-control");
  });

  it("still lets a caller override the size through className", () => {
    // The auth forms deliberately run a full-width `h-11 text-body` submit;
    // `cn()` must let the later class win, not drop it.
    render(<Button className="h-11 w-full text-body">x</Button>);
    expect(cls("x")).toContain("h-11");
    expect(cls("x")).not.toContain("h-9");
    expect(cls("x")).toContain("text-body");
    expect(cls("x")).not.toContain("text-control");
  });
});

describe("Button — what the resize must not regress", () => {
  it("renders the shared ripple loader and never `animate-spin`", () => {
    const { container } = render(<Button isLoading>Save</Button>);
    expect(container.innerHTML).not.toContain("animate-spin");
    expect(screen.getByRole("button", { name: /Save/ })).toBeDisabled();
  });

  it("keeps labels on one line, because every size is a FIXED height", () => {
    render(<Button size="sm">Join</Button>);
    expect(cls("Join")).toContain("whitespace-nowrap");
  });
});

/**
 * DISABLED AND LOADING — the 2026-08-14 lane.
 *
 * All four variants ended in `disabled:opacity-50`. One opacity on the whole
 * element multiplies fill and label TOGETHER, so the label does not dim, it
 * vanishes: the disabled "Continue" on /review/harness/batch-plan measured
 * 1.43:1 light / 1.78:1 dark against ~5.5:1 for every other muted string on
 * the same page. And because `isLoading` rides the same `disabled` attribute,
 * every loading button in the app — and every button the impersonation
 * read-only gate blocks — was faded the same way.
 */
describe("Button — disabled is a recipe, loading is not disabled", () => {
  const ALL = ["primary", "secondary", "ghost", "danger"] as const;

  it("never fades the whole control — no variant carries disabled:opacity-50", () => {
    render(
      <>
        {ALL.map((v) => (
          <Button key={v} variant={v} disabled>
            {v}
          </Button>
        ))}
      </>,
    );
    for (const v of ALL) {
      expect(cls(v), `${v} must not fade`).not.toContain("disabled:opacity-50");
    }
  });

  it("gives a disabled button an explicit fill AND label, not a fade", () => {
    render(
      <>
        {ALL.map((v) => (
          <Button key={v} variant={v} disabled>
            {v}
          </Button>
        ))}
      </>,
    );
    for (const v of ALL) {
      // The `!` is load-bearing on primary: `.light .glass-button-primary:disabled`
      // in globals.css is a 2-class selector and outranks a plain utility.
      expect(cls(v), `${v} fill`).toContain(
        "disabled:!bg-[var(--surface-secondary)]",
      );
      expect(cls(v), `${v} label`).toContain(
        "disabled:!text-[var(--glass-text-muted)]",
      );
      expect(cls(v), `${v} cursor`).toContain("disabled:cursor-not-allowed");
    }
  });

  it("keeps a LOADING button live-looking: busy, blocked, and never greyed", () => {
    render(
      <Button isLoading>Save changes</Button>,
    );
    const btn = screen.getByRole("button", { name: /Save changes/ });
    // Still blocks the second click — from the mouse and the keyboard.
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute("aria-busy", "true");
    // …but must NOT wear the disabled recipe, or "saving" reads as "broken".
    expect(btn.className).not.toContain("disabled:!bg-[var(--surface-secondary)]");
    expect(btn.className).not.toContain("disabled:!text-[var(--glass-text-muted)]");
    // Primary re-asserts the live fill over globals.css's `:disabled` rule.
    expect(btn.className).toContain("disabled:!bg-[var(--color-primary)]");
  });

  it("does not mark a plain disabled button busy", () => {
    render(<Button disabled>Continue</Button>);
    expect(screen.getByRole("button", { name: "Continue" })).not.toHaveAttribute(
      "aria-busy",
    );
  });
});

describe("Button — a 44px touch floor that cannot reach the desktop", () => {
  // The owner's 2026-08-08 h-8/h-9/h-11 desktop scale is fixed. `pointer: coarse`
  // is the correct lever precisely because no desktop viewport matches it at any
  // width, and `min-height` beats `height` so h-8 renders 44px under a finger.
  it("floors sm / md / icon at 44px on a coarse pointer only", () => {
    render(
      <>
        <Button size="sm">a</Button>
        <Button size="md">b</Button>
        <Button size="lg">c</Button>
        <Button size="icon" aria-label="d" />
      </>,
    );
    for (const name of ["a", "b", "d"]) {
      expect(cls(name), `${name} touch floor`).toContain(
        "[@media(pointer:coarse)]:min-h-11",
      );
    }
    // `icon` must stay square, not become a 36x44 rectangle.
    expect(cls("d")).toContain("[@media(pointer:coarse)]:min-w-11");
    // `lg` is already 44px; a floor there would be noise.
    expect(cls("c")).not.toContain("min-h-11");
  });

  it("leaves the desktop heights and the type step exactly where they were", () => {
    render(
      <>
        <Button size="sm">a</Button>
        <Button size="md">b</Button>
        <Button size="lg">c</Button>
        <Button size="icon" aria-label="d" />
      </>,
    );
    expect(cls("a")).toContain("h-8");
    expect(cls("b")).toContain("h-9");
    expect(cls("c")).toContain("h-11");
    expect(cls("d")).toContain("h-9");
    for (const n of ["a", "b", "c", "d"]) {
      expect(cls(n)).toContain("text-control");
    }
  });
});
