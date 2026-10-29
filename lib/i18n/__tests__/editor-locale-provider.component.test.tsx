// @vitest-environment jsdom
/**
 * The editor's language, end to end on the client: the provider loads it, the
 * settings card changes it, and Urdu flips the shell to right to left.
 *
 * The three failures this pins are the ones that are invisible in review:
 *   · a failed or slow fetch silently switching a Hindi reader to English;
 *   · a rejected PATCH leaving the selector showing a language that was never
 *     saved (an editor who reloads is then back in the old one, with no error);
 *   · Urdu rendering left to right, which is not a styling nit — it is the
 *     whole page laid out backwards for the reader.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import {
  EditorDirection,
  EditorLocaleProvider,
  useEditorLocale,
} from "@/lib/i18n/useEditorLocale";
import { EditorLanguageCard } from "@/components/settings/EditorLanguageCard";
import { hasTranslations } from "@/lib/i18n/catalogue";
import { LOCALE_LIST, type Locale } from "@/lib/i18n/locales";
import { closeOptions, openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";

/** The language an open-menu option stands for (its label is the endonym). */
const codeOf = (option: HTMLElement): Locale | undefined =>
  LOCALE_LIST.find((l) => option.textContent?.includes(l.endonym))?.code;
/** What the closed trigger shows for a locale code. */
const endonymOf = (code: Locale) => LOCALE_LIST.find((l) => l.code === code)?.endonym;

const fetchMock = vi.fn();

function ok(body: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
}

function Probe() {
  const { locale, dir, country } = useEditorLocale();
  return (
    <span data-testid="probe">{`${locale}|${dir}|${country ?? "none"}`}</span>
  );
}

function mount() {
  return render(
    <EditorLocaleProvider>
      <EditorDirection>
        <div data-testid="shell">
          <Probe />
          <EditorLanguageCard />
        </div>
      </EditorDirection>
    </EditorLocaleProvider>,
  );
}

/** The `dir` the shell actually inherits, read off the wrapper element. */
function shellDir() {
  return screen.getByTestId("shell").closest("[dir]")?.getAttribute("dir");
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loading the editor's language", () => {
  it("applies the stored language and country", async () => {
    fetchMock.mockReturnValue(ok({ locale: "hi", country: "IN" }));
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("hi|ltr|IN"),
    );
  });

  it("treats a never-chosen language as English, not as an error", async () => {
    fetchMock.mockReturnValue(ok({ locale: null, country: null }));
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("en|ltr|none"),
    );
  });

  it("keeps the last known language when the fetch fails", async () => {
    // An editor who goes offline keeps reading their own language. Being
    // switched to English by a network blip is the failure being prevented.
    window.localStorage.setItem("ripple.editor.locale", "ur");
    fetchMock.mockRejectedValue(new Error("offline"));
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("ur|rtl|none"),
    );
  });

  it("ignores a junk stored value rather than rendering a broken locale", async () => {
    window.localStorage.setItem("ripple.editor.locale", "klingon");
    fetchMock.mockRejectedValue(new Error("offline"));
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("en|ltr|none"),
    );
  });
});

describe("⚠️ Urdu reads right to left", () => {
  it("flips the whole editor subtree, and only for Urdu", async () => {
    fetchMock.mockReturnValue(ok({ locale: "ur", country: "PK" }));
    mount();
    await waitFor(() => expect(shellDir()).toBe("rtl"));
  });

  it("leaves every other language left to right", async () => {
    fetchMock.mockReturnValue(ok({ locale: "tl", country: "PH" }));
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("probe")).toHaveTextContent("tl|ltr|PH"),
    );
    expect(shellDir()).toBe("ltr");
  });
});

describe("the settings language selector", () => {
  it("offers every language in its own script", async () => {
    fetchMock.mockReturnValue(ok({ locale: "en", country: "US" }));
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("editor-language-select")).not.toBeDisabled(),
    );
    const labels = openOptions(screen.getByTestId("editor-language-select")).map(
      (o) => o.textContent,
    );
    closeOptions();
    // Every language is named in its OWN script — a reader looking for their
    // language finds it without reading English first.
    //
    // ⚠️ UPDATED 2026-08-28: these four carried a "— not translated yet" suffix
    // while their catalogues were empty. All four now ship the full 402-key
    // surface, so the suffix is gone and they are ordinary working choices.
    // The suffix MECHANISM is still guarded — see the empty-catalogue case in
    // catalogue.test.ts, which drives hasTranslations both ways.
    expect(labels).toEqual([
      "English",
      "हिन्दी",
      "Tagalog",
      "اردو",
      "Bahasa Indonesia",
    ]);
  });

  it("⛔ does not offer a language that has no strings as a working choice", async () => {
    // THE BUG THIS ENCODES: the owner picked हिन्दी, it saved to the database,
    // it was read back, and not one word on the page changed — because
    // TRANSLATIONS.hi is {}. A selector that silently accepts that click is
    // indistinguishable from a broken one. Every locale whose catalogue is
    // empty must be visibly unavailable, and English must never be.
    fetchMock.mockReturnValue(ok({ locale: "en", country: "US" }));
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("editor-language-select")).not.toBeDisabled(),
    );
    const options = openOptions(screen.getByTestId("editor-language-select"));
    expect(options).toHaveLength(LOCALE_LIST.length);
    const isDisabled = (o: HTMLElement) => o.getAttribute("aria-disabled") === "true";
    for (const option of options) {
      const code = codeOf(option) as Locale;
      expect(code).toBeDefined();
      // Asserted against hasTranslations, not against a frozen list, so this
      // test starts REQUIRING the option to be enabled the day its catalogue
      // lands instead of having to be rewritten.
      expect({ code, disabled: isDisabled(option) }).toEqual({
        code,
        disabled: !hasTranslations(code),
      });
    }
    // ⚠️ UPDATED 2026-08-28. This line used to assert at least ONE option was
    // disabled, which held only while catalogues were empty. Every locale now
    // has strings, so the honest assertion is the opposite: nothing is
    // disabled, because nothing is untranslated. The loop above is the real
    // guard either way — it is derived from `hasTranslations`, so it will start
    // demanding a disabled option again the moment a locale ships empty.
    expect(
      options.filter(isDisabled).map(codeOf),
      "every shipped locale is translated, so none should be disabled",
    ).toEqual([]);
  });

  it("persists the choice and takes effect without a reload", async () => {
    fetchMock.mockReturnValue(ok({ locale: "en", country: "US" }));
    mount();
    const select = screen.getByTestId("editor-language-select");
    await waitFor(() => expect(select).not.toBeDisabled());

    fetchMock.mockReturnValue(ok({ locale: "ur" }));
    await pickOption(select, endonymOf("ur")!);

    // In place: no reload, and the shell is already right to left.
    await waitFor(() => expect(shellDir()).toBe("rtl"));
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/editor/locale",
      expect.objectContaining({ method: "PATCH" }),
    );
    // And it survives the next reload.
    expect(window.localStorage.getItem("ripple.editor.locale")).toBe("ur");
  });

  it("rolls back and says so when the save is refused", async () => {
    fetchMock.mockReturnValue(ok({ locale: "hi", country: "IN" }));
    mount();
    const select = screen.getByTestId("editor-language-select");
    await waitFor(() => expect(selectedText(select)).toBe(endonymOf("hi")));

    fetchMock.mockResolvedValue({ ok: false, json: () => Promise.resolve({}) });
    await pickOption(select, endonymOf("ur")!);

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    // Back to what is actually on the server, not to what was clicked.
    expect(selectedText(screen.getByTestId("editor-language-select"))).toBe(endonymOf("hi"));
    expect(window.localStorage.getItem("ripple.editor.locale")).toBe("hi");
  });
});
