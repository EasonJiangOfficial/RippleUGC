// @vitest-environment jsdom
/**
 * A free-tier / expired-trial account is kicked from the Discord by the sweep.
 * The card must never hand it an invite, on ANY render: not only the one right
 * after `?discord=not_entitled` (that param is stripped), but on a plain reload
 * too, driven by the server's `entitled: false`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

const loc = vi.hoisted(() => ({ current: "en" as string }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/lib/i18n/useEditorLocale", async (orig) => {
  const { translatorFor } = await import("@/lib/i18n/catalogue");
  return {
    ...(await orig<typeof import("@/lib/i18n/useEditorLocale")>()),
    useEditorT: (ns: never) => translatorFor(loc.current as never, ns),
  };
});

import { DiscordConnectionCard, DiscordConnectionCardView, type LinkStatus } from "../DiscordConnectionCard";
import { translatorFor } from "@/lib/i18n/catalogue";

const NOT_IN_GUILD: LinkStatus = {
  linked: true, linkedAt: "2026-10-01T12:00:00.000Z", discordUsername: "Free Fan", configured: true, missingConfig: [],
  startPath: "/api/oauth/discord/link", inGuild: false, membershipReason: "not_in_guild", membershipUserActionable: true,
};
const noop = () => {};
const viewProps = {
  notice: null, isLoading: false, loadFailed: false, confirmingDisconnect: false, isDisconnecting: false,
  onConnect: noop, onReload: noop, onStartDisconnect: noop, onCancelDisconnect: noop, onConfirmDisconnect: noop,
};

beforeEach(() => { loc.current = "en"; });
afterEach(() => { vi.unstubAllGlobals(); });

function stubStatus(status: LinkStatus) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(status) }) as unknown as Response));
}

describe("entitled: false from the server, no query param", () => {
  it("a kicked free user reloading /settings gets no join panel and no invite, only the upgrade copy", async () => {
    stubStatus({ ...NOT_IN_GUILD, entitled: false });
    const { container } = render(<DiscordConnectionCard />);
    await screen.findByTestId("discord-linked-state");
    expect(screen.queryByTestId("discord-join-server-link")).toBeNull();
    expect(screen.queryByTestId("discord-guild-missing")).toBeNull();
    expect(container.querySelector("a[href*='discord.gg']")).toBeNull();
    expect(screen.getByTestId("discord-link-notice").getAttribute("data-status")).toBe("not_entitled");
  });

  it("control: the same payload with entitled: true still offers the join panel", async () => {
    stubStatus({ ...NOT_IN_GUILD, entitled: true });
    render(<DiscordConnectionCard />);
    await screen.findByTestId("discord-guild-missing");
    expect(screen.getAllByTestId("discord-join-server-link").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("discord-link-notice")).toBeNull();
  });

  it("an unlinked free user sees the not-connected sentence whole, with no invite anchor", () => {
    render(<DiscordConnectionCardView {...viewProps} status={{ ...NOT_IN_GUILD, linked: false, entitled: false }} />);
    expect(screen.queryByTestId("discord-join-server-link")).toBeNull();
    expect(screen.getByTestId("discord-not-connected").textContent).toContain("Private channels are created after you join the Ripple server.");
    expect(screen.queryByTestId("discord-setup-wait")).toBeNull();
  });
});

describe("no locale renders a dangling fragment of the description", () => {
  for (const locale of ["en", "hi", "ur"]) {
    it(`${locale}: not entitled renders no part of the description sentence`, () => {
      loc.current = locale;
      const description = translatorFor(locale as never, "workspace")("discord.description");
      expect(description).toContain("{joinLink}");
      const { container } = render(
        <DiscordConnectionCardView {...viewProps} status={{ ...NOT_IN_GUILD, entitled: false }} />,
      );
      const text = container.textContent ?? "";
      // Every clause of the description (split on any sentence mark) is absent.
      for (const clause of description.split(/[.!?。।۔{}]/).map((c) => c.trim()).filter((c) => c.length > 8)) {
        expect(text).not.toContain(clause);
      }
      expect(screen.queryByTestId("discord-join-server-link")).toBeNull();
    });
  }
});

describe("the community invite is an anchor ONLY once entitled: true is known", () => {
  const anchors = (c: HTMLElement) => c.querySelectorAll("a[data-testid='discord-join-server-link']").length;
  const IN_GUILD: LinkStatus = { ...NOT_IN_GUILD, inGuild: true, membershipReason: "member", membershipUserActionable: false };

  it("loading: plain words, no anchor", () => {
    const { container } = render(<DiscordConnectionCardView {...viewProps} isLoading status={null} />);
    expect(anchors(container)).toBe(0);
    expect(screen.getAllByTestId("discord-join-server-text").length).toBeGreaterThan(0);
  });

  it("load failed: plain words, no anchor (view and container)", async () => {
    const { container, unmount } = render(<DiscordConnectionCardView {...viewProps} loadFailed status={null} />);
    expect(anchors(container)).toBe(0);
    expect(screen.getAllByTestId("discord-join-server-text").length).toBeGreaterThan(0);
    unmount();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, text: async () => "{}" }) as unknown as Response));
    const live = render(<DiscordConnectionCard />);
    await screen.findByTestId("discord-load-failed");
    expect(anchors(live.container)).toBe(0);
  });

  it("entitled: false: no anchor", () => {
    const { container } = render(<DiscordConnectionCardView {...viewProps} status={{ ...IN_GUILD, entitled: false }} />);
    expect(anchors(container)).toBe(0);
  });

  it("entitled absent (unknown): no anchor", () => {
    const { container } = render(<DiscordConnectionCardView {...viewProps} status={IN_GUILD} />);
    expect(anchors(container)).toBe(0);
  });

  it("entitled: true: the only state with the community anchor", () => {
    const { container } = render(<DiscordConnectionCardView {...viewProps} status={{ ...IN_GUILD, entitled: true }} />);
    expect(anchors(container)).toBeGreaterThan(0);
  });

  it("the EDITOR invite is unaffected: an anchor even while loading", () => {
    const EDITOR = "https://discord.gg/editor-invite";
    const { container } = render(<DiscordConnectionCardView {...viewProps} inviteUrl={EDITOR} isLoading status={null} />);
    expect(container.querySelector(`a[href='${EDITOR}']`)).not.toBeNull();
  });
});
