/**
 * Ripple V2 design-language page — route contract.
 *
 * app/review/harness/design-language/page.tsx does exactly two things with
 * runtime input, and both are load-bearing:
 *
 *  1. It is a harness surface, so it MUST 404 in a production build. Every
 *     other page under app/review/harness/ carries the same guard; this one
 *     renders an entire unreleased visual language, so losing the guard
 *     leaks the next redesign to anyone who guesses the URL.
 *  2. It reads ?theme= off the query string. `theme === "dark"` is a strict
 *     equality against a value Next types as `string | undefined` but which
 *     at runtime can also be a string[] (a repeated query key) — and which
 *     is attacker-controlled in general. Everything that is not exactly
 *     "dark" must fall back to light, and the raw value must never reach the
 *     client component.
 *
 * Both are asserted against the REAL page module.
 */
import { describe, it, expect, vi, afterEach } from "vitest";

// next/font runs a build-time font loader that cannot execute under vitest;
// the page only uses the returned `.variable` class name.
vi.mock("next/font/google", () => ({
  Geist_Mono: () => ({ variable: "__geist_mono_var" }),
}));

const NOT_FOUND = new Error("NEXT_NOT_FOUND");
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw NOT_FOUND;
  },
}));

import DesignLanguagePage from "@/app/review/harness/design-language/page";

/** Render the server component and dig out the props handed to the client. */
async function initialTheme(theme?: unknown): Promise<unknown> {
  const el = (await DesignLanguagePage({
    searchParams: Promise.resolve({ theme } as { theme?: string }),
  })) as unknown as { props: { children: { props: Record<string, unknown> } } };
  return el.props.children.props.initialTheme;
}

describe("design-language page — production gate", () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    vi.unstubAllEnvs();
    expect(process.env.NODE_ENV).toBe(original);
  });

  it("404s in a production build", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(DesignLanguagePage({ searchParams: Promise.resolve({}) })).rejects.toBe(NOT_FOUND);
  });

  it("still 404s in production when a theme is supplied", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(
      DesignLanguagePage({ searchParams: Promise.resolve({ theme: "dark" }) }),
    ).rejects.toBe(NOT_FOUND);
  });

  it("renders outside production", async () => {
    await expect(initialTheme()).resolves.toBe("light");
  });
});

describe("design-language page — the mono font is route-scoped", () => {
  /**
   * Geist Mono is loaded here, not in the root layout, and reaches the CSS
   * only through the wrapper's `.variable` class. Drop the wrapper and every
   * .dl-mono / .dl-num element silently falls back to the system monospace —
   * a page whose whole point is that the numbers are set in mono.
   */
  it("wraps the client in next/font's variable class", async () => {
    const el = (await DesignLanguagePage({ searchParams: Promise.resolve({}) })) as unknown as {
      props: { className?: string; children: unknown };
    };
    expect(el.props.className).toBe("__geist_mono_var");
  });
});

describe("design-language page — ?theme= parsing", () => {
  it("opens on dark for the exact value", async () => {
    await expect(initialTheme("dark")).resolves.toBe("dark");
  });

  it("defaults to light when the key is absent", async () => {
    await expect(initialTheme(undefined)).resolves.toBe("light");
  });

  it("defaults to light for the explicit light value", async () => {
    await expect(initialTheme("light")).resolves.toBe("light");
  });

  it.each([
    ["uppercase", "DARK"],
    ["mixed case", "Dark"],
    ["padded", " dark "],
    ["empty string", ""],
    ["unknown theme", "sepia"],
    ["truthy junk", "1"],
  ])("falls back to light for %s", async (_label, value) => {
    await expect(initialTheme(value)).resolves.toBe("light");
  });

  it("falls back to light when the key is repeated (Next hands back an array)", async () => {
    // ?theme=dark&theme=dark — a real request shape, and NOT typed as one.
    await expect(initialTheme(["dark", "dark"])).resolves.toBe("light");
    await expect(initialTheme(["dark"])).resolves.toBe("light");
  });

  it("never passes hostile input through to the client component", async () => {
    for (const hostile of [
      '"><script>alert(1)</script>',
      "dark; --dl-bg: red",
      "../../etc/passwd",
      "dark​",
      null,
      0,
      {},
    ]) {
      // Only ever one of the two literals — the raw value is discarded.
      await expect(initialTheme(hostile)).resolves.toBe("light");
    }
  });
});

describe("design-language page — the mono font is loaded, not linked at runtime", () => {
  /**
   * The page's own comment promises "self-hosted at build — no runtime CDN,
   * no new dependency". next/font keeps that promise only if the font is
   * declared through the loader; a hand-written <link> to fonts.googleapis
   * (the reflex fix when the variable stops resolving) silently reintroduces
   * a third-party request on a page that renders unreleased brand work, and
   * ships a render-blocking round trip with it.
   */
  it("declares the face through next/font, not a stylesheet link", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(
      join(__dirname, "..", "..", "app", "review", "harness", "design-language", "page.tsx"),
      "utf8",
    );
    expect(src).toMatch(/from "next\/font\/google"/);
    expect(src).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/);
  });

  it("titles the tab, so a reviewer with ten harness tabs open can tell them apart", async () => {
    const mod = await import("@/app/review/harness/design-language/page");
    expect(mod.metadata?.title).toEqual(expect.stringMatching(/\S/));
  });
});
