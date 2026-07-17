// @vitest-environment jsdom
/**
 * MessagingIntegrationCard integration tests — manual Discord setup wiring.
 *
 * Covers:
 *   - the Discord card offers "Set up manually"; the Slack card does NOT
 *   - a successful manual save reloads the card and flips it to Connected
 *     (same state OAuth lands in — the channel mapping section appears)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  configure,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { MessagingIntegrationCard } from "@/components/brand/messaging/MessagingIntegrationCard";
import { ToastProvider } from "@/lib/toast-context";

// The "flips to Connected" case is a genuinely multi-hop async chain: a POST
// save, then a reload that fires 3 GETs via Promise.all, then a re-render.
// All on real timers with mocked-but-still-async promises. Under full-suite
// parallel CPU contention the default 1000ms asyncUtilTimeout can starve
// before that chain settles even though nothing is actually broken (the
// sibling flake to AlertsPageClient's — same shape, same fix: give the wait
// real headroom, file-scoped, without touching what's asserted).
configure({ asyncUtilTimeout: 5000 });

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
const INVITE =
  "https://discord.com/oauth2/authorize?client_id=cid&scope=bot&permissions=19456";

const fetchMock = vi.fn();

function jsonRes(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

/**
 * Stateful backend stub: the channels routes answer from `connectedState`,
 * which the manual POST flips — so a successful save followed by the card's
 * reload genuinely transitions not-connected → connected.
 */
function mockBackend() {
  let connectedState = false;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === "/api/brand/messaging/discord/manual" && init?.method === "POST") {
      connectedState = true;
      return jsonRes({ ok: true, guildId: GUILD, guildName: "My Guild", channelId: null });
    }
    if (url === "/api/brand/messaging/discord/manual") {
      return jsonRes({
        configured: true,
        inviteUrl: INVITE,
        connection: connectedState
          ? { guildId: GUILD, guildName: "My Guild", channelId: null }
          : null,
      });
    }
    if (url.endsWith("/channels")) {
      return jsonRes({ connected: connectedState, creators: [], mappings: [] });
    }
    if (url.endsWith("/available-channels")) {
      return jsonRes({ connected: connectedState, channels: [] });
    }
    if (url.endsWith("/feedback-channel")) {
      return jsonRes({
        connected: connectedState,
        feedbackChannelId: null,
        feedbackChannelName: null,
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
}

function setup(platform: "DISCORD" | "SLACK") {
  return render(
    <ToastProvider>
      <MessagingIntegrationCard platform={platform} />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  mockBackend();
});
afterEach(() => vi.unstubAllGlobals());

describe("MessagingIntegrationCard — manual Discord setup", () => {
  it("offers manual setup on the Discord card only", async () => {
    setup("DISCORD");
    await waitFor(() =>
      expect(screen.getByTestId("discord-manual-toggle")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("connect-discord")).toBeInTheDocument();
  });

  it("does NOT offer manual setup on the Slack card", async () => {
    setup("SLACK");
    await waitFor(() =>
      expect(screen.getByTestId("connect-slack")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("discord-manual-toggle")).not.toBeInTheDocument();
  });

  it("a successful manual save flips the card to Connected (channel mapping appears)", async () => {
    setup("DISCORD");
    await waitFor(() =>
      expect(screen.getByTestId("discord-manual-toggle")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("discord-connected")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("discord-manual-toggle"));
    fireEvent.change(screen.getByTestId("discord-manual-guild-id"), {
      target: { value: GUILD },
    });
    // DiscordManualSetup loads its OWN `configured` flag via a separate GET
    // (MANUAL_PATH) fired from its own mount effect — independent of the
    // parent card's `load()`. The Save button stays `disabled` until that
    // fetch resolves. Under CPU contention that resolution can still be
    // in flight when this synchronous fireEvent chain runs; clicking a
    // disabled button is a silent no-op (no POST, no state change), and the
    // final waitFor below then times out waiting for a state that was never
    // going to happen. This was the actual root cause of the ~1/3 CI flake —
    // #789's asyncUtilTimeout bump patched the wrong layer (a slower final
    // assertion) without addressing the click that never fired. Waiting for
    // the button to become enabled makes the click deterministic regardless
    // of scheduling.
    await waitFor(() =>
      expect(screen.getByTestId("discord-manual-save")).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByTestId("discord-manual-save"));

    // The save flips the stub's state; the card reloads → Connected badge +
    // the channel-mapping section (empty-roster hint) render.
    await waitFor(() =>
      expect(screen.getByTestId("discord-connected")).toBeInTheDocument(),
    );
    expect(screen.getByText(/channel mapping/i)).toBeInTheDocument();
    expect(screen.queryByTestId("connect-discord")).not.toBeInTheDocument();
  });
});
