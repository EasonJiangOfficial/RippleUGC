// @vitest-environment jsdom
/**
 * RIGHT-TO-LEFT, FOR REAL — the two halves of `EditorDirection`, and the one
 * that used to be missing.
 *
 * The sibling suite (editor-locale-provider.component.test.tsx) already pins
 * that the SUBTREE flips. This one pins the part that subtree could never
 * cover: everything a React PORTAL puts on `document.body`. Modals, slide-outs
 * and every Radix surface the editor screens are built from mount OUTSIDE the
 * provider's DOM, so a `dir` on a wrapper div does not reach them. An editor
 * reading Urdu got a mirrored page and left-to-right dialogs, which is worse
 * than no RTL at all — the two halves of the screen disagree about which way
 * the language runs.
 *
 * ⚠️ THESE ASSERTIONS ARE ABOUT `dir`, NOT ABOUT LAYOUT. jsdom has no layout
 * engine, so no test here can prove a margin actually moved. What it CAN prove
 * is that the attribute the browser needs is on an ancestor of the portalled
 * node — which is the whole mechanism, since Tailwind's logical utilities and
 * the `rtl:` variant both key off exactly that. The layout itself is proven by
 * screenshot, not here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { createPortal } from "react-dom";
import {
  EditorDirection,
  EditorLocaleProvider,
  URDU_FONT_CLASS,
} from "@/lib/i18n/useEditorLocale";
import { LOCALE_CODES, LOCALES, type Locale } from "@/lib/i18n/locales";

const fetchMock = vi.fn();

function served(locale: Locale) {
  fetchMock.mockReturnValue(
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ locale, country: null }),
    }),
  );
}

/**
 * A stand-in for every portalled surface in the product. It does exactly what
 * `components/ui/Modal.tsx`, `components/ui/SlideoutPanel.tsx` and the Radix
 * primitives do — `createPortal(..., document.body)` — and nothing else, so a
 * failure here is about direction and never about that component's own props.
 */
function PortalledSurface() {
  return createPortal(
    <div data-testid="portal-surface">dialog body</div>,
    document.body,
  );
}

function mount() {
  return render(
    <EditorLocaleProvider>
      <EditorDirection>
        <div data-testid="in-tree">page body</div>
        <PortalledSurface />
      </EditorDirection>
    </EditorLocaleProvider>,
  );
}

/** The `dir` an element actually INHERITS — the nearest ancestor that sets one. */
function inheritedDir(testId: string): string | null {
  return (
    screen.getByTestId(testId).closest("[dir]")?.getAttribute("dir") ?? null
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  window.localStorage.clear();
  document.documentElement.removeAttribute("dir");
  document.documentElement.setAttribute("lang", "en");
  document.documentElement.classList.remove(URDU_FONT_CLASS);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the direction the locale resolves to", () => {
  /**
   * Every locale, not just Urdu. A guard that only checks `ur` passes just as
   * happily if someone marks Hindi RTL by accident — and Devanagari read right
   * to left is a page nobody can use.
   */
  it.each(LOCALE_CODES.map((c) => [c, LOCALES[c].dir] as const))(
    "serves %s as dir=%s, in the subtree AND on the document",
    async (locale, expected) => {
      served(locale);
      mount();
      await waitFor(() => {
        expect(inheritedDir("in-tree")).toBe(expected);
        expect(document.documentElement.getAttribute("dir")).toBe(expected);
      });
    },
  );

  it("marks Urdu as the only right-to-left locale of the five", () => {
    const rtl = LOCALE_CODES.filter((c) => LOCALES[c].dir === "rtl");
    expect(rtl).toEqual(["ur"]);
  });
});

describe("portalled surfaces", () => {
  it("puts a document.body portal in the same direction as the page", async () => {
    served("ur");
    mount();
    await waitFor(() => {
      expect(inheritedDir("in-tree")).toBe("rtl");
      expect(inheritedDir("portal-surface")).toBe("rtl");
    });

    // The point of the whole exercise: the portalled node is NOT inside the
    // provider's subtree…
    const surface = screen.getByTestId("portal-surface");
    expect(screen.getByTestId("in-tree").contains(surface)).toBe(false);
    // …and it is still right-to-left, because <html> carries the attribute.
    expect(inheritedDir("portal-surface")).toBe("rtl");
  });

  it("leaves a portal left-to-right for a left-to-right locale", async () => {
    served("id");
    mount();
    await waitFor(() => {
      expect(inheritedDir("in-tree")).toBe("ltr");
      expect(inheritedDir("portal-surface")).toBe("ltr");
    });
  });
});

describe("what the document carries, and gives back", () => {
  it("sets lang so a screen reader announces Urdu as Urdu", async () => {
    served("ur");
    mount();
    await waitFor(() =>
      expect(document.documentElement.getAttribute("lang")).toBe("ur"),
    );
  });

  it("applies the Nastaliq class for Urdu only", async () => {
    served("ur");
    const view = mount();
    await waitFor(() =>
      expect(document.documentElement.classList.contains(URDU_FONT_CLASS)).toBe(
        true,
      ),
    );
    view.unmount();
    expect(document.documentElement.classList.contains(URDU_FONT_CLASS)).toBe(
      false,
    );
  });

  it("does not load the Nastaliq class for Hindi", async () => {
    served("hi");
    mount();
    await waitFor(() =>
      expect(document.documentElement.getAttribute("lang")).toBe("hi"),
    );
    expect(document.documentElement.classList.contains(URDU_FONT_CLASS)).toBe(
      false,
    );
  });

  /**
   * ⚠️ RESTORE, DO NOT CLEAR. An editor who navigates out of /editor must not
   * leave the rest of the product mirrored. Asserting the ATTRIBUTE IS GONE
   * (not merely "ltr") is deliberate: the root layout renders no `dir` at all,
   * and putting one back would be this bug with a different value.
   */
  it("gives the document back exactly as it found it", async () => {
    served("ur");
    const view = mount();
    await waitFor(() =>
      expect(document.documentElement.getAttribute("dir")).toBe("rtl"),
    );
    view.unmount();
    expect(document.documentElement.getAttribute("dir")).toBeNull();
    expect(document.documentElement.getAttribute("lang")).toBe("en");
  });
});
