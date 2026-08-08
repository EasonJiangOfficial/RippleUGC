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
