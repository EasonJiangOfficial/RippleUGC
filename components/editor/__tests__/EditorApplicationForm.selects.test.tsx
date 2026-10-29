// @vitest-environment jsdom
/**
 * /become-editor's four pickers (country, years, weekly capacity, turnaround)
 * are the app's standard dropdown since the owner's 2026-10-29 ruling ("the ui
 * need to match"). They keep the invalid state (aria-invalid on the trigger),
 * the label link (htmlFor -> trigger id), and send the picked VALUE, not the
 * label, to onSubmit.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";
import { EditorApplicationForm } from "@/components/editor/EditorApplicationForm";
import { EditorDirection, EditorLocaleProvider } from "@/lib/i18n/useEditorLocale";

const IDS = ["ea-country", "ea-years", "ea-capacity", "ea-turnaround"];

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function trigger(id: string) {
  const el = document.getElementById(id);
  expect(el?.getAttribute("role")).toBe("combobox");
  return el as HTMLElement;
}

describe("EditorApplicationForm pickers", () => {
  it("an empty submit marks all four pickers invalid and does not submit", () => {
    const onSubmit = vi.fn();
    render(<EditorApplicationForm accountEmail="a@example.com" maxActiveClaims={3} onSubmit={onSubmit} />);
    expect(selectedText(trigger("ea-country"))).toBe("Select a country");
    for (const id of IDS) expect(trigger(id).getAttribute("aria-invalid")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Send my application" }));
    expect(onSubmit).not.toHaveBeenCalled();
    for (const id of IDS) expect(trigger(id).getAttribute("aria-invalid")).toBe("true");
  });

  it("each picker sends the picked value", async () => {
    const onSubmit = vi.fn();
    render(
      <EditorApplicationForm
        accountEmail="a@example.com"
        maxActiveClaims={3}
        onSubmit={onSubmit}
        initialAnswers={{
          country: "US",
          portfolioUrls: ["https://example.com/reel"],
          yearsEditing: "UNDER_1",
          software: ["CAPCUT"],
          weeklyVideoCapacity: 1,
          turnaround: "UNDER_24H",
          discordHandle: "editor#1",
        }}
      />,
    );
    await pickOption(trigger("ea-country"), "Pakistan");
    await pickOption(trigger("ea-years"), "3 to 5 years");
    await pickOption(trigger("ea-capacity"), "8 per week");
    await pickOption(trigger("ea-turnaround"), "2 to 3 days");
    expect(selectedText(trigger("ea-country"))).toBe("Pakistan");

    fireEvent.click(screen.getByRole("button", { name: "Update my application" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      country: "PK",
      yearsEditing: "THREE_TO_FIVE",
      weeklyVideoCapacity: 8,
      turnaround: "TWO_TO_THREE_DAYS",
    });
  });

  // Radix writes dir="ltr" on the trigger and the portalled menu unless a
  // DirectionProvider says otherwise; the native <select> inherited RTL.
  it("in Urdu, every trigger and the open menu are right to left", async () => {
    window.localStorage.setItem("ripple.editor.locale", "ur");
    render(
      <EditorLocaleProvider persist={false}>
        <EditorDirection>
          <EditorApplicationForm accountEmail="a@example.com" maxActiveClaims={3} onSubmit={vi.fn()} />
        </EditorDirection>
      </EditorLocaleProvider>,
    );
    await waitFor(() => expect(document.documentElement.getAttribute("dir")).toBe("rtl"));
    for (const id of IDS) expect(trigger(id).getAttribute("dir")).toBe("rtl");
    fireEvent.click(trigger("ea-country"));
    expect((await screen.findByRole("listbox")).getAttribute("dir")).toBe("rtl");
  });
});
