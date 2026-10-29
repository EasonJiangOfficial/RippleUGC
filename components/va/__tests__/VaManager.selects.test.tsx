// @vitest-environment jsdom
/**
 * VaManager's "Assign a creator…" action picker and VaShiftEditor's timezone
 * picker, both the app's standard dropdown since the owner's 2026-10-29 ruling
 * ("the ui need to match").
 *
 * The action picker is controlled at "", so it snaps back to its placeholder
 * after every pick. The proof that it does: the server keeps listing the same
 * creator (the assignment "failed" to stick), and a SECOND pick of that same
 * creator must still fire. A trigger left on the picked value would swallow
 * it, because Radix only reports a change of value.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup } from "@testing-library/react";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";
import { VaManager } from "@/components/va/VaManager";

const ASSIGN = "/api/brand/team/va-assignments";
const DATA = {
  vas: [{ userId: "va-1", name: "Vee Ay", email: "va@example.com", image: null }],
  creators: [
    { userId: "c-1", name: "Jo Creator", email: "jo@example.com", image: null },
    { userId: "c-2", name: "Kim Creator", email: "kim@example.com", image: null },
  ],
  assignments: [],
  maxPerVa: 3,
};

function stubFetch(profile: unknown = { timezone: "", workingHours: null }) {
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = u.includes("/shift")
      ? init?.method === "PUT"
        ? { profile: JSON.parse(String(init.body)) }
        : { profile }
      : init?.method === "POST"
        ? { ok: true }
        : DATA;
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("VaManager assign picker", () => {
  it("assigns on pick, snaps back to the placeholder, and fires again for the same creator", async () => {
    const fetchMock = stubFetch();
    render(<VaManager inviteEndpoint="/api/brand/team" hideInvite />);
    const posts = () =>
      fetchMock.mock.calls.filter(
        ([u, init]) => String(u) === ASSIGN && (init as RequestInit | undefined)?.method === "POST",
      );

    for (const n of [1, 2]) {
      const picker = await screen.findByRole("combobox", { name: "Assign a creator" });
      await waitFor(() => expect(picker).not.toBeDisabled());
      expect(selectedText(picker)).toBe("Assign a creator…");
      await pickOption(picker, "Jo Creator");
      await waitFor(() => expect(posts()).toHaveLength(n));
      expect(JSON.parse(String((posts()[n - 1][1] as RequestInit).body))).toEqual({
        vaUserId: "va-1",
        creatorUserId: "c-1",
      });
      await waitFor(() =>
        expect(
          selectedText(screen.getByRole("combobox", { name: "Assign a creator" })),
        ).toBe("Assign a creator…"),
      );
    }
  });
});

describe("VaShiftEditor timezone picker", () => {
  it("shows the default zone for a stored empty zone, and saves the picked zone", async () => {
    const fetchMock = stubFetch({ timezone: "", workingHours: null });
    render(<VaManager inviteEndpoint="/api/brand/team" hideInvite />);

    fireEvent.click(await screen.findByRole("button", { name: /shift & hours/i }));
    const tz = await screen.findByRole("combobox", { name: "Timezone" });
    expect(selectedText(tz)).toBe("America/Los_Angeles");

    await pickOption(tz, "Europe/London");
    expect(selectedText(screen.getByRole("combobox", { name: "Timezone" }))).toBe(
      "Europe/London",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save shift" }));
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
      );
      expect(put).toBeTruthy();
      expect(JSON.parse(String((put![1] as RequestInit).body)).timezone).toBe("Europe/London");
    });
  });
});
