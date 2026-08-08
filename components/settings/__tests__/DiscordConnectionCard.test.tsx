// @vitest-environment jsdom
/**
 * DiscordConnectionCard — the entry point the Discord feature shipped without.
 *
 * Before this card existed a creator could not link a Discord account at all
 * except by typing `/api/oauth/discord/link` into the address bar, so
 * `assertAutoEditingAllowed` answered `not_linked` for every user forever.
 * And `/settings` ignored `?discord=` entirely, so someone who DID complete
 * the flow saw nothing and could not tell success from failure.
 *
 * What these tests pin:
 *   - all NINE callback statuses render, distinctly, and the param is then
 *     consumed so a refresh does not re-announce a stale outcome;
 *   - a linked account never sees a bare "Connect" button (the reason people
 *     link three times);
 *   - disconnect is two-step and sends the confirmation the route demands;
 *   - an unconfigured deployment SAYS SO instead of offering a button that
 *     lands on a 503 JSON blob.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import {
  DISCORD_LINK_STATUSES,
  describeDiscordLinkStatus,
} from "@/lib/discord/link-status";

const replace = vi.fn();
let currentSearch = new URLSearchParams("");
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => currentSearch,
}));

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}));

import { DiscordConnectionCard } from "@/components/settings/DiscordConnectionCard";

const UNLINKED = {
  linked: false,
  linkedAt: null,
  discordUserId: null,
  configured: true,
  missingConfig: [],
  startPath: "/api/oauth/discord/link",
};

const LINKED = {
  ...UNLINKED,
  linked: true,
  linkedAt: "2026-08-05T10:00:00.000Z",
  discordUserId: "222222222222222222",
};

/** A fetch stub that answers the two endpoints this card touches. */
function stubFetch(
  linkStatus: unknown,
  opts: { gate?: unknown; deleteResponse?: unknown; deleteOk?: boolean } = {},
) {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/discord/link")) {
      if (init?.method === "DELETE") {
        return {
          ok: opts.deleteOk !== false,
          status: opts.deleteOk === false ? 500 : 200,
          text: async () => JSON.stringify(opts.deleteResponse ?? UNLINKED),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(linkStatus),
      } as unknown as Response;
    }
    if (url.startsWith("/api/discord/auto-edit-gate")) {
      return {
        ok: true,
        json: async () =>
          opts.gate ?? {
            allowed: true,
            reason: "member",
            message: "You're in the Ripple Discord — auto-editing is available.",
            joinUrl: "https://discord.gg/example",
            actionLabel: "Open Discord",
            userActionable: false,
          },
      } as unknown as Response;
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", f);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  currentSearch = new URLSearchParams("");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the unlinked state — the affordance that did not exist", () => {
  it("offers a Connect Discord control", async () => {
    stubFetch(UNLINKED);
    render(<DiscordConnectionCard />);
    const btn = await screen.findByTestId("discord-connect-button");
    expect(btn.textContent).toContain("Connect Discord");
  });

  it("navigates to the LINK route (a full navigation, not a fetch)", async () => {
    // The route answers 302 -> discord.com; fetch() would follow it into an
    // opaque CORS failure, so this must be a location assignment.
    stubFetch(UNLINKED);
    const assigned: string[] = [];
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        get href() {
          return "https://app/settings";
        },
        set href(v: string) {
          assigned.push(v);
        },
      },
    });
    render(<DiscordConnectionCard />);
    fireEvent.click(await screen.findByTestId("discord-connect-button"));
    expect(assigned).toEqual(["/api/oauth/discord/link"]);
  });

  it("does NOT ask Discord about a membership it cannot have", async () => {
    const f = stubFetch(UNLINKED);
    render(<DiscordConnectionCard />);
    await screen.findByTestId("discord-connect-button");
    const urls = f.mock.calls.map((c) => c[0] as string);
    expect(urls.some((u) => u.startsWith("/api/discord/auto-edit-gate"))).toBe(false);
  });

  it("says the deployment is not switched on INSTEAD of offering a dead button", async () => {
    stubFetch({ ...UNLINKED, configured: false, missingConfig: ["DISCORD_CLIENT_ID"] });
    render(<DiscordConnectionCard />);
    await screen.findByTestId("discord-not-configured");
    expect(screen.queryByTestId("discord-connect-button")).toBeNull();
  });
});

describe("the linked state — why people link three times", () => {
  it("says CONNECTED, with the date, and shows no Connect button", async () => {
    stubFetch(LINKED);
    render(<DiscordConnectionCard />);
    const panel = await screen.findByTestId("discord-linked-state");
    expect(panel.textContent).toMatch(/Discord account connected/i);
    expect(panel.textContent).toMatch(/Connected on August 5, 2026/);
    expect(screen.queryByTestId("discord-connect-button")).toBeNull();
  });

  it("shows WHICH Discord account, so a wrong link is identifiable", async () => {
    stubFetch(LINKED);
    render(<DiscordConnectionCard />);
    const panel = await screen.findByTestId("discord-linked-state");
    expect(panel.textContent).toContain("222222222222222222");
  });

  it("renders no membership panel for a creator who IS in the guild", async () => {
    stubFetch(LINKED);
    render(<DiscordConnectionCard />);
    await screen.findByTestId("discord-linked-state");
    await waitFor(() =>
      expect(screen.queryByTestId("auto-edit-gate-notice")).toBeNull(),
    );
  });

  it("surfaces the SERVER's sentence when linked but not in the guild", async () => {
    stubFetch(LINKED, {
      gate: {
        allowed: false,
        reason: "not_in_guild",
        message: "Join the server with the account you connected and it'll unlock.",
        joinUrl: "https://discord.gg/example",
        actionLabel: "Join the Discord",
        userActionable: true,
      },
    });
    render(<DiscordConnectionCard />);
    await screen.findByText(/Join the server with the account you connected/i);
    expect(
      screen.getByRole("link", { name: /join the discord/i }).getAttribute("href"),
    ).toBe("https://discord.gg/example");
  });
});

describe("disconnect — the undo the backend had no route for", () => {
  it("is TWO-STEP: the first press only asks", async () => {
    const f = stubFetch(LINKED);
    render(<DiscordConnectionCard />);
    fireEvent.click(await screen.findByRole("button", { name: /^disconnect$/i }));
    await screen.findByTestId("discord-disconnect-confirm");
    expect(f.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === "DELETE")).toBe(
      false,
    );
  });

  it("can be cancelled without touching anything", async () => {
    const f = stubFetch(LINKED);
    render(<DiscordConnectionCard />);
    fireEvent.click(await screen.findByRole("button", { name: /^disconnect$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /cancel/i }));
    await waitFor(() =>
      expect(screen.queryByTestId("discord-disconnect-confirm")).toBeNull(),
    );
    expect(f.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === "DELETE")).toBe(
      false,
    );
  });

  it("sends DELETE with the confirmation the route demands", async () => {
    const f = stubFetch(LINKED);
    render(<DiscordConnectionCard />);
    fireEvent.click(await screen.findByRole("button", { name: /^disconnect$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /yes, disconnect/i }));
    await waitFor(() => {
      const del = f.mock.calls.find(
        (c) => (c[1] as RequestInit | undefined)?.method === "DELETE",
      );
      expect(del).toBeTruthy();
      expect(del![0]).toBe("/api/discord/link");
      expect(JSON.parse((del![1] as RequestInit).body as string)).toEqual({
        confirm: "DISCONNECT",
      });
    });
  });

  it("flips the card back to the Connect affordance on success", async () => {
    stubFetch(LINKED);
    render(<DiscordConnectionCard />);
    fireEvent.click(await screen.findByRole("button", { name: /^disconnect$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /yes, disconnect/i }));
    await screen.findByTestId("discord-connect-button");
    expect(toastSuccess).toHaveBeenCalled();
  });

  it("keeps the linked state and tells the user when the DELETE fails", async () => {
    stubFetch(LINKED, { deleteOk: false, deleteResponse: { error: "nope" } });
    render(<DiscordConnectionCard />);
    fireEvent.click(await screen.findByRole("button", { name: /^disconnect$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /yes, disconnect/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("nope"));
    expect(screen.getByTestId("discord-linked-state")).toBeTruthy();
  });
});

describe("the nine callback statuses — /settings?discord=<status>", () => {
  it("renders a DISTINCT notice for every one of them", async () => {
    const seen = new Set<string>();
    for (const status of DISCORD_LINK_STATUSES) {
      cleanup();
      currentSearch = new URLSearchParams(`discord=${status}`);
      stubFetch(status === "linked" ? LINKED : UNLINKED);
      render(<DiscordConnectionCard />);
      const notice = await screen.findByTestId("discord-link-notice");
      expect(notice.getAttribute("data-status")).toBe(status);
      const expected = describeDiscordLinkStatus(status);
      expect(notice.textContent).toContain(expected.title);
      expect(notice.textContent).toContain(expected.message);
      expect(seen.has(notice.textContent ?? ""), `${status} duplicates another`).toBe(false);
      seen.add(notice.textContent ?? "");
    }
    expect(seen.size).toBe(DISCORD_LINK_STATUSES.length);
  });

  it("reads `denied` and `not_configured` COMPLETELY differently", async () => {
    // The owner's explicit ask: a cancelled consent screen and an
    // unconfigured deployment must not say the same thing.
    currentSearch = new URLSearchParams("discord=denied");
    stubFetch(UNLINKED);
    render(<DiscordConnectionCard />);
    const denied = await screen.findByTestId("discord-link-notice");
    const deniedText = denied.textContent ?? "";
    expect(denied.getAttribute("data-tone")).toBe("info");
    // A cancelled flow is retryable…
    expect(denied.querySelector("button")).toBeTruthy();

    cleanup();
    currentSearch = new URLSearchParams("discord=not_configured");
    stubFetch({ ...UNLINKED, configured: false, missingConfig: ["DISCORD_CLIENT_ID"] });
    render(<DiscordConnectionCard />);
    const unconfigured = await screen.findByTestId("discord-link-notice");
    expect(unconfigured.textContent).not.toBe(deniedText);
    expect(unconfigured.getAttribute("data-tone")).toBe("danger");
    // …an unconfigured deployment is NOT: a retry would fail identically.
    expect(unconfigured.querySelector("button")).toBeNull();
  });

  it("CONSUMES the param, so a refresh does not re-announce a stale outcome", async () => {
    currentSearch = new URLSearchParams("discord=linked");
    stubFetch(LINKED);
    render(<DiscordConnectionCard />);
    await screen.findByTestId("discord-link-notice");
    expect(replace).toHaveBeenCalledWith("/settings", { scroll: false });
  });

  it("strips ONLY its own param, leaving the rest of the query intact", async () => {
    currentSearch = new URLSearchParams("tab=billing&discord=denied");
    stubFetch(UNLINKED);
    render(<DiscordConnectionCard />);
    await screen.findByTestId("discord-link-notice");
    expect(replace).toHaveBeenCalledWith("/settings?tab=billing", { scroll: false });
  });

  it("renders NOTHING for an absent or hand-typed status", async () => {
    for (const q of ["", "discord=", "discord=lol", "discord=LINKED"]) {
      cleanup();
      vi.clearAllMocks();
      currentSearch = new URLSearchParams(q);
      stubFetch(UNLINKED);
      render(<DiscordConnectionCard />);
      await screen.findByTestId("discord-connect-button");
      expect(screen.queryByTestId("discord-link-notice"), q).toBeNull();
      // An unrecognised value is left alone rather than rewritten.
      expect(replace, q).not.toHaveBeenCalled();
    }
  });
});
