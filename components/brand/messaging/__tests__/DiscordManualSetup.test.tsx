// @vitest-environment jsdom
/**
 * Component tests for the manual Discord server setup form (Auto Feedback UI).
 *
 * Covers:
 *   - collapsed by default; "Set up manually" expands the form with the invite
 *     link from GET /api/brand/messaging/discord/manual
 *   - save success POSTs the SANITIZED ids and calls onConnected (the parent
 *     reload that flips the card to connected)
 *   - a 422 renders the inline error INCLUDING the invite link Discord-side
 *     failures hand back (bot not in guild)
 *   - client-side snowflake validation blocks a bad id without a POST
 *   - connected state shows the current server + a collapsed "Change server"
 *   - configured:false greys the form out (save disabled)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { DiscordManualSetup } from "@/components/brand/messaging/DiscordManualSetup";

// Cache the passthrough per tag — an uncached Proxy mock remounts subtrees on
// every render (see framer-motion mock remounts note).
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) =>
          React.createElement(tag, props),
        ),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const GUILD = "123456789012345678";
const CHANNEL = "987654321098765432";
const INVITE =
  "https://discord.com/oauth2/authorize?client_id=cid&scope=bot&permissions=19456";

const fetchMock = vi.fn();
const onConnected = vi.fn();

function jsonRes(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

/** GET info default: configured, no existing connection. */
function mockInfo(info: unknown) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === "/api/brand/messaging/discord/manual" && init?.method === "POST") {
      return jsonRes({ ok: true, guildId: GUILD, guildName: "My Guild", channelId: null });
    }
    if (url === "/api/brand/messaging/discord/manual") return jsonRes(info);
    throw new Error(`unexpected fetch: ${url}`);
  });
}

function setup(connected = false) {
  return render(
    <DiscordManualSetup connected={connected} onConnected={onConnected} />,
  );
}

/** Expand the form and wait for the async GET info to enable it. */
async function expandReady() {
  fireEvent.click(screen.getByTestId("discord-manual-toggle"));
  await waitFor(() =>
    expect(screen.getByTestId("discord-manual-guild-id")).not.toBeDisabled(),
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  onConnected.mockReset();
  mockInfo({ configured: true, inviteUrl: INVITE, connection: null });
});
afterEach(() => vi.unstubAllGlobals());

describe("DiscordManualSetup", () => {
  it("is collapsed by default and expands with the invite link on 'Set up manually'", async () => {
    setup();
    expect(screen.getByTestId("discord-manual-toggle")).toHaveTextContent(
      "Set up manually",
    );
    expect(screen.queryByTestId("discord-manual-form")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("discord-manual-toggle"));
    expect(screen.getByTestId("discord-manual-form")).toBeInTheDocument();
    expect(screen.getByTestId("discord-manual-guild-id")).toBeInTheDocument();
    expect(screen.getByTestId("discord-manual-channel-id")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("discord-manual-invite")).toHaveAttribute(
        "href",
        INVITE,
      ),
    );
  });

  it("save success POSTs sanitized ids and calls onConnected (card flips to connected)", async () => {
    setup();
    await expandReady();
    // Paste with quotes + whitespace — the form sanitizes before POSTing.
    fireEvent.change(screen.getByTestId("discord-manual-guild-id"), {
      target: { value: `  "${GUILD}"  ` },
    });
    fireEvent.change(screen.getByTestId("discord-manual-channel-id"), {
      target: { value: ` ${CHANNEL} ` },
    });
    fireEvent.click(screen.getByTestId("discord-manual-save"));

    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    const post = fetchMock.mock.calls.find(
      ([url, init]) =>
        url === "/api/brand/messaging/discord/manual" && init?.method === "POST",
    );
    expect(post).toBeTruthy();
    expect(JSON.parse(post?.[1]?.body as string)).toEqual({
      guildId: GUILD,
      defaultChannelId: CHANNEL,
    });
    // Form collapses after a successful save.
    expect(screen.queryByTestId("discord-manual-form")).not.toBeInTheDocument();
  });

  it("omits defaultChannelId from the POST when the field is blank", async () => {
    setup();
    await expandReady();
    fireEvent.change(screen.getByTestId("discord-manual-guild-id"), {
      target: { value: GUILD },
    });
    fireEvent.click(screen.getByTestId("discord-manual-save"));

    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(post?.[1]?.body as string)).toEqual({ guildId: GUILD });
  });

  it("renders a 422 inline, including the invite link when the bot is missing", async () => {
    const inviteWithGuild = `${INVITE}&guild_id=${GUILD}`;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonRes(
          {
            error: "The Ripple bot isn't in that server yet. Invite it first, then save again.",
            inviteUrl: inviteWithGuild,
          },
          false,
          422,
        );
      }
      return jsonRes({ configured: true, inviteUrl: INVITE, connection: null });
    });

    setup();
    await expandReady();
    fireEvent.change(screen.getByTestId("discord-manual-guild-id"), {
      target: { value: GUILD },
    });
    fireEvent.click(screen.getByTestId("discord-manual-save"));

    await waitFor(() =>
      expect(screen.getByTestId("discord-manual-error")).toHaveTextContent(
        /bot isn't in that server/i,
      ),
    );
    expect(screen.getByTestId("discord-manual-error-invite")).toHaveAttribute(
      "href",
      inviteWithGuild,
    );
    expect(onConnected).not.toHaveBeenCalled();
    // Form stays open so the brand can fix the input and retry.
    expect(screen.getByTestId("discord-manual-form")).toBeInTheDocument();
  });

  it("blocks an invalid server id client-side (inline error, no POST)", async () => {
    setup();
    await expandReady();
    fireEvent.change(screen.getByTestId("discord-manual-guild-id"), {
      target: { value: "not-a-snowflake" },
    });
    fireEvent.click(screen.getByTestId("discord-manual-save"));

    await waitFor(() =>
      expect(screen.getByTestId("discord-manual-error")).toHaveTextContent(
        /17 to 20 digit/,
      ),
    );
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post).toBeUndefined();
  });

  it("when connected, shows the current server and a collapsed 'Change server'", async () => {
    mockInfo({
      configured: true,
      inviteUrl: INVITE,
      connection: { guildId: GUILD, guildName: "My Guild", channelId: null },
    });
    setup(true);

    await waitFor(() =>
      expect(screen.getByTestId("discord-connected-server")).toHaveTextContent(
        "My Guild",
      ),
    );
    expect(screen.getByTestId("discord-connected-server")).toHaveTextContent(GUILD);
    expect(screen.getByTestId("discord-manual-toggle")).toHaveTextContent(
      "Change server",
    );
    expect(screen.queryByTestId("discord-manual-form")).not.toBeInTheDocument();
  });

  it("greys out when Discord env isn't configured (save disabled, hint shown)", async () => {
    mockInfo({ configured: false, inviteUrl: null, connection: null });
    setup();
    fireEvent.click(screen.getByTestId("discord-manual-toggle"));

    await waitFor(() =>
      expect(screen.getByTestId("discord-manual-unconfigured")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("discord-manual-save")).toBeDisabled();
    expect(screen.getByTestId("discord-manual-guild-id")).toBeDisabled();
  });
});
