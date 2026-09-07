// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const localeState = vi.hoisted(() => ({ locale: "en", dir: "ltr" }));
vi.mock("@/lib/i18n/useEditorLocale", () => ({ useEditorLocale: () => localeState, useEditorT: () => (key: string) => key }));
import { TranslatedEditorNote } from "../TranslatedEditorNote";
const source = { kind: "request", id: "job", field: "original" } as const;
const original = "  शुरुआत तेज़ रखें।\n00:04  ";
const ui = (text = original) => <TranslatedEditorNote source={source} original={text} />;
const response = (text: string, locale = "en", sourceText = original) => Response.json({ original: sourceText, targetLocale: locale, translatedText: text, sourceLanguage: "hi" });
beforeEach(() => { localeState.locale = "en"; localeState.dir = "ltr"; vi.clearAllMocks(); });
it("keeps the original while loading, then toggles the exact original on demand", async () => {
  let resolve!: (r: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { resolve = done; })));
  const view = render(ui());
  expect(view.container.textContent).toBe(original);
  await act(async () => resolve(response("Keep it quick.")));
  expect(screen.getByText("Keep it quick.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "translation.viewOriginal" }));
  expect(view.container.textContent).toContain(original);
  expect(screen.getByText(/शुरुआत/).getAttribute("dir")).toBe("auto");
});
it("ignores an old locale response and shows Urdu right-to-left", async () => {
  const pending: Array<(response: Response) => void> = [];
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => pending.push(done))));
  const view = render(ui());
  localeState.locale = "ur"; localeState.dir = "rtl";
  view.rerender(ui());
  await act(async () => pending[1](response("آغاز تیز رکھیں۔", "ur")));
  await act(async () => pending[0](response("Stale English")));
  expect(screen.queryByText("Stale English")).toBeNull();
  expect(screen.getByText("آغاز تیز رکھیں۔").getAttribute("dir")).toBe("rtl");
});
it("never shows a translation for changed source text", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response("Old translation", "en", "Another brief")));
  const view = render(ui());
  await screen.findByText("translation.unavailable");
  expect(view.container.textContent).toContain(original);
  expect(screen.queryByText("Old translation")).toBeNull();
});
it("preserves the original on refusal and retries only on a click", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(response("Keep it quick.")));
  const view = render(ui());
  await screen.findByText("translation.unavailable");
  expect(view.container.textContent).toContain(original);
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "translation.retry" }));
  expect(await screen.findByText("Keep it quick.")).toBeTruthy();
});
it("does not label same-language notes as translated", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(original)));
  render(ui());
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(screen.queryByText("translation.label")).toBeNull();
});
