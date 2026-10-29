// @vitest-environment jsdom
/** BUG 2 — the preview wall's 403 reads as a fault; say what to do instead. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { READ_ONLY_SESSION_CODE } from "@/lib/community/mutation-guard";
import { ShareableInviteLink } from "@/components/team/ShareableInviteLink";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

function stubFetch(postBody: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return {
          ok: false,
          status: 403,
          json: async () => postBody,
        } as unknown as Response;
      }
      return {
        ok: true,
        json: async () => ({ links: [] }),
      } as unknown as Response;
    }),
  );
}

beforeEach(() => vi.clearAllMocks());

async function clickGenerate() {
  render(<ShareableInviteLink apiBase="/api/brand/team" />);
  await userEvent.click(
    await screen.findByRole("button", { name: /generate link/i }),
  );
}

describe("ShareableInviteLink — read-only preview", () => {
  it("shows the exit-the-preview copy for the read-only-session code", async () => {
    stubFetch({
      error: "Read-only session: action blocked while viewing as a member",
      code: READ_ONLY_SESSION_CODE,
    });
    await clickGenerate();
    expect(
      await screen.findByText("Exit the preview to change invite links."),
    ).toBeTruthy();
  });

  it("keeps the server's own message for any other error", async () => {
    stubFetch({ error: "Nope" });
    await clickGenerate();
    expect(await screen.findByText("Nope")).toBeTruthy();
  });
});

describe("ShareableInviteLink — role picker (owner 2026-10-29: standard dropdown)", () => {
  it("defaults to Manager and generates the picked role's link", async () => {
    stubFetch({ error: "Nope" });
    render(<ShareableInviteLink apiBase="/api/brand/team" />);
    const picker = await screen.findByRole("combobox", { name: "Invite link role" });
    expect(selectedText(picker)).toBe("Manager");
    expect(openOptions(picker).map((o) => o.textContent)).toEqual(["Manager", "Editor", "VA"]);
    closeOptions();

    await pickOption(screen.getByRole("combobox", { name: "Invite link role" }), "VA");
    await userEvent.click(screen.getByRole("button", { name: /generate link/i }));
    const post = vi
      .mocked(fetch)
      .mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "POST");
    expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({ role: "VA" });
  });
});
