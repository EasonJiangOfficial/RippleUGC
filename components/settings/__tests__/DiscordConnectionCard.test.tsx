// @vitest-environment jsdom
/**
 * DiscordConnectionCard — the settings entry point for the identity link.
 *
 * The view half takes every state as a prop, so all of them are asserted
 * directly rather than through a network sequence. The container half is
 * exercised for the two behaviours that carry risk: Connect must be a full
 * navigation to the state-minting route (never a client-built discord.com URL),
 * and Disconnect must send the confirm body only after a second click.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const replace = vi.fn();
let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => new URLSearchParams(search),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: toastSuccess, error: toastError }),
}));

import {
  DiscordConnectionCard,
  DISCORD_INVITE_URL,
  DiscordConnectionCardView,
  type LinkStatus,
} from "../DiscordConnectionCard";
import {
  DISCORD_LINK_STATUSES,
  describeDiscordLinkStatus,
} from "@/lib/discord/link-status";

function expectJoinInvite(container: HTMLElement) {
  const links = screen.getAllByTestId("discord-join-server-link");
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    expect(link.getAttribute("href")).toBe(DISCORD_INVITE_URL);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toMatch(/noopener/);
    expect(link.textContent).toMatch(/join the Ripple server/i);
  }
  expect(container.textContent).toMatch(/private channels/i);
  expect(container.textContent).toMatch(/Ripple server/i);
  expect(container.textContent ?? "").not.toMatch(/[—–]/);
}

const NOT_LINKED: LinkStatus = {
  linked: false,
  linkedAt: null,
  discordUsername: null,
  configured: true,
  missingConfig: [],
  startPath: "/api/oauth/discord/link",
};
const LINKED: LinkStatus = {
  ...NOT_LINKED,
  linked: true,
  linkedAt: "2026-08-09T12:00:00.000Z",
  discordUsername: "Ripple Fan",
  // The real payload always carries it; the community invite needs it confirmed.
  entitled: true,
};
/** Connected AND in the guild: the only combination that unblocks a payout. */
const IN_GUILD: LinkStatus = {
  ...LINKED,
  inGuild: true,
  membershipReason: "member",
  membershipUserActionable: false,
};
/**
 * In the guild, and the sweep has NOT reached them: no role, no channels.
 * The window the owner fell into after connecting a second account.
 */
const SETTING_UP: LinkStatus = { ...IN_GUILD, provisioned: false };
/** In the guild AND stamped by the sweep. Genuinely done. */
const FULLY_SET_UP: LinkStatus = { ...IN_GUILD, provisioned: true };
/** Connected, never joined. The half nothing used to mention. */
const NOT_IN_GUILD: LinkStatus = {
  ...LINKED,
  inGuild: false,
  membershipReason: "not_in_guild",
  membershipUserActionable: true,
};
/** Connected, and OUR check is broken. Not the same statement at all. */
const UNCHECKABLE: LinkStatus = {
  ...LINKED,
  inGuild: false,
  membershipReason: "bot_misconfigured",
  membershipUserActionable: false,
};

const noop = () => {};
const viewProps = {
  notice: null,
  status: NOT_LINKED,
  isLoading: false,
  loadFailed: false,
  confirmingDisconnect: false,
  isDisconnecting: false,
  onConnect: noop,
  onReload: noop,
  onStartDisconnect: noop,
  onCancelDisconnect: noop,
  onConfirmDisconnect: noop,
};

describe("DiscordConnectionCardView states", () => {
  it("renders NOT CONNECTED with a Connect button", () => {
    render(<DiscordConnectionCardView {...viewProps} />);
    const notConnected = screen.getByTestId("discord-not-connected");
    expect(notConnected).toBeTruthy();
    expect(screen.getByTestId("discord-connect-button")).toBeTruthy();
    expect(screen.queryByTestId("discord-linked-state")).toBeNull();
    // Pre-connect copy must name joining the server. Connecting only stores
    // the Discord account id; private channels come from the guild invite.
    expect(notConnected.textContent).toMatch(/private channels/i);
    expect(notConnected.textContent).toMatch(/Ripple server/i);
    // 2026-10-12: an unlinked creator is never handed the public community
    // invite (joining through it never links a Ripple account); the words stay
    // as plain text and the Connect button is the way in.
    expect(screen.queryAllByTestId("discord-join-server-link")).toHaveLength(0);
    expect(screen.getAllByTestId("discord-join-server-text").length).toBeGreaterThan(0);
    const card = screen.getByTestId("discord-connection-card");
    expect(card.innerHTML).not.toContain(DISCORD_INVITE_URL);
    // No "joining with the link above" when there is no link above.
    const wait = screen.queryByTestId("discord-setup-wait");
    if (wait) expect(wait.textContent).not.toMatch(/link above/i);
  });

  it("names joining the Ripple server in the header after connect too", () => {
    render(<DiscordConnectionCardView {...viewProps} status={LINKED} />);
    expectJoinInvite(screen.getByTestId("discord-connection-card"));
    // The invite is not only on the not-connected panel. the sidebar Connect Discord card is
    // permanently dismissible, so this card is the remaining route.
    expect(screen.queryByTestId("discord-not-connected")).toBeNull();
    expect(screen.getAllByTestId("discord-join-server-link").length).toBe(1);
  });

  it("renders CONNECTED with the display name and date, never a raw id", () => {
    render(<DiscordConnectionCardView {...viewProps} status={LINKED} />);
    const linked = screen.getByTestId("discord-linked-state");
    expect(linked.textContent).toContain("Connected as Ripple Fan");
    expect(linked.textContent).toContain("August 9, 2026");
    // A snowflake is 17-20 digits; none may reach the page.
    expect(linked.textContent ?? "").not.toMatch(/\d{17,20}/);
    expect(screen.queryByTestId("discord-connect-button")).toBeNull();
  });

  it("still says connected when Discord gave us no display name", () => {
    render(
      <DiscordConnectionCardView
        {...viewProps}
        status={{ ...LINKED, discordUsername: null }}
      />,
    );
    expect(screen.getByTestId("discord-linked-state").textContent).toContain(
      "Discord account connected",
    );
  });

  it("renders every one of the nine ERROR/outcome notices distinctly", () => {
    for (const status of DISCORD_LINK_STATUSES) {
      const notice = describeDiscordLinkStatus(status);
      const { unmount } = render(
        <DiscordConnectionCardView {...viewProps} notice={notice} />,
      );
      const el = screen.getByTestId("discord-link-notice");
      expect(el.getAttribute("data-status")).toBe(status);
      expect(el.getAttribute("data-tone")).toBe(notice.tone);
      expect(el.textContent).toContain(notice.title);
      expect(el.textContent).toContain(notice.message);
      // The retry affordance follows the copy, so an unfixable outcome has no
      // button offering a fix.
      if (notice.retryLabel === null) {
        expect(el.querySelector("button")).toBeNull();
      } else {
        expect(el.querySelector("button")?.textContent).toContain(
          notice.retryLabel,
        );
      }
      unmount();
    }
  });

  it("renders the not-configured state with NO connect button", () => {
    render(
      <DiscordConnectionCardView
        {...viewProps}
        status={{ ...NOT_LINKED, configured: false, missingConfig: ["DISCORD_CLIENT_ID"] }}
      />,
    );
    expect(screen.getByTestId("discord-not-configured")).toBeTruthy();
    // Offering Connect against a deployment with no credentials is a dead end.
    expect(screen.queryByTestId("discord-connect-button")).toBeNull();
  });

  it("renders the loading and could-not-read states", () => {
    const { unmount } = render(
      <DiscordConnectionCardView {...viewProps} isLoading status={null} />,
    );
    expect(screen.getByTestId("discord-loading")).toBeTruthy();
    unmount();
    render(<DiscordConnectionCardView {...viewProps} loadFailed status={null} />);
    expect(screen.getByTestId("discord-load-failed")).toBeTruthy();
    // Never a Connect button on an unknown state: an already-linked user
    // clicking it can only end at already_linked.
    expect(screen.queryByTestId("discord-connect-button")).toBeNull();
  });

  // ═══ THE THREE STATES A CONNECTED ACCOUNT CAN BE IN ══════════════════════
  //
  // Being paid needs BOTH a connected account and a place in the Ripple server,
  // and the payout gate refuses on either. Before this panel the card knew only
  // "connected", so somebody who connected and never joined was told nothing at
  // all and stayed quietly unpayable.
  describe("which half is missing", () => {
    it("CONNECTED AND IN THE SERVER reads as done, with no join prompt", () => {
      render(<DiscordConnectionCardView {...viewProps} status={IN_GUILD} />);
      const panel = screen.getByTestId("discord-guild-member");
      expect(panel.getAttribute("data-reason")).toBe("member");
      expect(panel.textContent).toMatch(/you are in the ripple server/i);
      expect(screen.queryByTestId("discord-guild-missing")).toBeNull();
      expect(screen.queryByTestId("discord-guild-unknown")).toBeNull();
      // No second invite: there is nothing left to do.
      expect(screen.getAllByTestId("discord-join-server-link").length).toBe(1);
    });

    it("CONNECTED BUT NOT IN THE SERVER says so, says why, and offers the invite", () => {
      render(<DiscordConnectionCardView {...viewProps} status={NOT_IN_GUILD} />);
      const panel = screen.getByTestId("discord-guild-missing");
      expect(panel.getAttribute("data-reason")).toBe("not_in_guild");
      expect(panel.textContent).toMatch(/not in the ripple server/i);
      // The consequence, stated rather than left to be discovered at payout time.
      expect(panel.textContent).toMatch(/payouts stay closed/i);
      // ⚠️ MANUAL JOIN SURVIVES. Anyone who would rather join by hand still can.
      const invite = panel.querySelector('[data-testid="discord-join-server-link"]');
      expect(invite).not.toBeNull();
      expect(invite?.getAttribute("href")).toBe(DISCORD_INVITE_URL);
      // Still connected: the link half is NOT re-offered as if it failed.
      expect(screen.getByTestId("discord-linked-state")).toBeTruthy();
      expect(screen.queryByTestId("discord-connect-button")).toBeNull();
      expect(panel.textContent ?? "").not.toMatch(/[—–]/);
    });

    it("AN UNCHECKABLE MEMBERSHIP is our fault, and never reads as theirs", () => {
      render(<DiscordConnectionCardView {...viewProps} status={UNCHECKABLE} />);
      const panel = screen.getByTestId("discord-guild-unknown");
      expect(panel.getAttribute("data-reason")).toBe("bot_misconfigured");
      expect(panel.textContent).toMatch(/on us and not on you/i);
      // It must NOT be the accusation panel.
      expect(screen.queryByTestId("discord-guild-missing")).toBeNull();
      expect(panel.textContent).not.toMatch(/you have not joined/i);
      // The invite still works even when our check does not.
      expect(
        panel.querySelector('[data-testid="discord-join-server-link"]'),
      ).not.toBeNull();
    });

    /**
     * ⛔ THE SECOND BUG REPORT. Owner, 2026-08-29, having connected a second
     * Discord account and read "both halves are done": *"I dont see the new
     * channel for me created"*. He was right and the card was wrong —
     * `guilds.join` adds a member with no role and no channels, and the sweep
     * grants them on its next tick.
     */
    it("IN THE SERVER BUT NOT YET SET UP does not claim to be set up", () => {
      render(<DiscordConnectionCardView {...viewProps} status={SETTING_UP} />);
      const panel = screen.getByTestId("discord-guild-setting-up");
      expect(panel.getAttribute("data-reason")).toBe("member");
      // The claim that was false.
      expect(panel.textContent).not.toMatch(/both halves are done/i);
      expect(screen.queryByTestId("discord-guild-member")).toBeNull();
      // What is actually happening, and roughly how long it takes.
      expect(panel.textContent).toMatch(/10 minutes/);
      expect(panel.textContent).toMatch(/you do not have to do anything/i);
      // They are ALREADY in the guild, so an invite is not a route to anything.
      expect(panel.querySelector('[data-testid="discord-join-server-link"]')).toBeNull();
      expect(panel.textContent ?? "").not.toMatch(/[—–]/);
    });

    it("goes back to plain DONE once the sweep has stamped them", () => {
      render(<DiscordConnectionCardView {...viewProps} status={FULLY_SET_UP} />);
      expect(screen.getByTestId("discord-guild-member")).toBeTruthy();
      expect(screen.queryByTestId("discord-guild-setting-up")).toBeNull();
    });

    it("says NOTHING about set-up when the payload could not tell", () => {
      // `provisioned` absent = unknown. Silence, not a manufactured wait.
      render(<DiscordConnectionCardView {...viewProps} status={IN_GUILD} />);
      expect(screen.queryByTestId("discord-guild-setting-up")).toBeNull();
      expect(screen.getByTestId("discord-guild-member")).toBeTruthy();
    });

    it("renders the three panels as three DIFFERENT things", () => {
      const seen = new Set<string>();
      for (const status of [IN_GUILD, NOT_IN_GUILD, UNCHECKABLE]) {
        const { unmount } = render(
          <DiscordConnectionCardView {...viewProps} status={status} />,
        );
        seen.add(screen.getByTestId("discord-connection-card").textContent ?? "");
        unmount();
      }
      expect(seen.size).toBe(3);
    });

    it("says NOTHING about the server when the payload carried no membership", () => {
      // Silence beats a guess on the panel whose whole job is to stop guessing.
      render(<DiscordConnectionCardView {...viewProps} status={LINKED} />);
      expect(screen.queryByTestId("discord-guild-member")).toBeNull();
      expect(screen.queryByTestId("discord-guild-missing")).toBeNull();
      expect(screen.queryByTestId("discord-guild-unknown")).toBeNull();
    });

    it("never shows a server panel to somebody who is not connected", () => {
      render(
        <DiscordConnectionCardView
          {...viewProps}
          status={{ ...NOT_LINKED, inGuild: false, membershipReason: "not_linked", membershipUserActionable: true }}
        />,
      );
      expect(screen.getByTestId("discord-not-connected")).toBeTruthy();
      expect(screen.queryByTestId("discord-guild-missing")).toBeNull();
    });

    /**
     * ⛔ THE COMPLAINT THAT STARTED THIS. Owner, 2026-08-29: *"when I tried
     * connecting discord it directed to here, it didnt say it was inviting me
     * to the server it was a oauth connection thing"*.
     *
     * The card DID say it, in grey, in a column beside the button. So the
     * assertion is not "the words exist" — it is that they sit AFTER the
     * button in reading order, which is where somebody about to press it
     * actually looks.
     */
    it("names the consent screen BEFORE the redirect, under the button", () => {
      render(<DiscordConnectionCardView {...viewProps} />);
      const panel = screen.getByTestId("discord-not-connected");
      const button = screen.getByTestId("discord-connect-button");
      const notice = screen.getByTestId("discord-consent-notice");
      expect(notice.textContent).toMatch(/join servers for you/i);
      // What Discord is about to ask is named as OURS, not as a mystery scope.
      expect(notice.textContent).toMatch(/adding you to the Ripple server/i);
      expect(
        button.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING,
        "the consent notice must follow the button, not sit beside it",
      ).toBeTruthy();
      expect(panel.textContent ?? "").not.toMatch(/[—–]/);
    });

    it("warns that being in the server is minutes ahead of being set up", () => {
      render(<DiscordConnectionCardView {...viewProps} />);
      const wait = screen.getByTestId("discord-setup-wait");
      expect(wait.textContent).toMatch(/10 minutes/);
      // 2026-10-12: an unlinked creator is not shown the community invite, so
      // "joining with the link above" would point at nothing.
      expect(wait.textContent).not.toMatch(/at once/i);
    });

    it("keeps the faster-route line where an editor invite is shown above it", () => {
      // ⚠️ THE EDITOR INVITE IS THE FASTER ROUTE TO A ROLE and must not
      // disappear: it grants the role ON JOIN, while the automatic join does not.
      render(<DiscordConnectionCardView {...viewProps} inviteUrl="https://discord.gg/editor-invite-x" />);
      const wait = screen.getByTestId("discord-setup-wait");
      expect(wait.textContent).toMatch(/at once/i);
      expect(screen.getAllByTestId("discord-join-server-link")[0].getAttribute("href")).toBe("https://discord.gg/editor-invite-x");
    });

    it("tells an unconnected person that connecting ALSO joins the server", () => {
      // The whole point of the guilds.join scope: one step, not two. A card
      // that still implied two errands would keep producing half-done editors.
      render(<DiscordConnectionCardView {...viewProps} />);
      expect(screen.getByTestId("discord-not-connected").textContent).toMatch(
        /one step and not two/i,
      );
    });
  });

  it("states the REAL consequence of disconnecting, and not a scarier one", () => {
    render(
      <DiscordConnectionCardView {...viewProps} status={LINKED} confirmingDisconnect />,
    );
    const text = screen.getByTestId("discord-disconnect-confirm").textContent ?? "";
    // What actually breaks: the bot cannot resolve the slash-command caller.
    expect(text).toMatch(/\/remind/);
    expect(text).toMatch(/\/note/);
    // What does NOT break, said out loud rather than left to fear: the digest
    // and alert pings go to a channel and are not keyed on this link.
    expect(text).toMatch(/not affected/i);
    // And the reason unlink exists at all.
    expect(text).toMatch(/frees this discord account/i);
    expect(text).not.toMatch(/[—–]/);
  });
});

describe("DiscordConnectionCard behaviour", () => {
  const origLocation = window.location;

  beforeEach(() => {
    search = "";
    replace.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { ...origLocation, href: "https://app.example.com/settings" },
    });
  });
  afterEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: origLocation,
    });
    vi.unstubAllGlobals();
  });

  function stubFetch(impl: (url: string, init?: RequestInit) => unknown) {
    const fn = vi.fn(async (url: string, init?: RequestInit) => {
      const body = impl(url, init);
      // safeJson() reads res.text() and parses it, so a stub with only json()
      // silently yields null and the card falls into its load-failed branch.
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  it("sends Connect through the server route that mints the signed state", async () => {
    stubFetch(() => NOT_LINKED);
    render(<DiscordConnectionCard />);
    const btn = await screen.findByTestId("discord-connect-button");
    await userEvent.click(btn);
    // A client-built discord.com URL would carry no state at all, and a fetch()
    // would follow the 302 into an opaque CORS failure.
    //
    // ⚠️ RE-EXPRESSED, NOT WEAKENED (owner 2026-08-27: *"joining the discord
    // should be in their settings too"*). The card now also tells the start
    // route WHERE THE PERSON WAS, because an editor mounting it at
    // /editor/settings would otherwise be returned to /editor/onboarding by the
    // callback's role default. The route ALLOWLISTS the value before signing it
    // (see DISCORD_LINK_RETURN_PATHS), so it is a signed field with a closed set
    // of values, not a redirect parameter. The route itself is unchanged, which
    // is what this test is about.
    expect(window.location.href).toBe(
      "/api/oauth/discord/link?returnTo=%2Fsettings",
    );
    expect(window.location.href).not.toMatch(/discord\.com/);
  });

  it("an editor mount returns to ITS OWN page, not the creator default", async () => {
    stubFetch(() => NOT_LINKED);
    render(<DiscordConnectionCard returnTo="/editor/settings" />);
    await userEvent.click(await screen.findByTestId("discord-connect-button"));
    expect(window.location.href).toBe(
      "/api/oauth/discord/link?returnTo=%2Feditor%2Fsettings",
    );
  });

  it("shows the outcome from ?discord= once, then strips the param", async () => {
    search = "discord=already_linked&tab=creator";
    stubFetch(() => NOT_LINKED);
    render(<DiscordConnectionCard />);
    const notice = await screen.findByTestId("discord-link-notice");
    expect(notice.getAttribute("data-status")).toBe("already_linked");
    // The unrelated query survives; only ours is removed, so a refresh does not
    // re-announce a stale outcome.
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/settings?tab=creator", {
        scroll: false,
      }),
    );
  });

  it("renders nothing for a hand-typed ?discord= value", async () => {
    search = "discord=lol";
    stubFetch(() => NOT_LINKED);
    render(<DiscordConnectionCard />);
    await screen.findByTestId("discord-connect-button");
    expect(screen.queryByTestId("discord-link-notice")).toBeNull();
  });

  it("disconnects only after a second click, and sends the confirm body", async () => {
    const fetchFn = stubFetch((_url, init) =>
      init?.method === "DELETE" ? NOT_LINKED : LINKED,
    );
    render(<DiscordConnectionCard />);
    await userEvent.click(await screen.findByTestId("discord-disconnect-button"));
    // First click only opens the confirmation: nothing has been sent.
    expect(
      fetchFn.mock.calls.some(([, init]) => (init as RequestInit)?.method === "DELETE"),
    ).toBe(false);

    await userEvent.click(screen.getByTestId("discord-disconnect-confirm-button"));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());

    const del = fetchFn.mock.calls.find(
      ([, init]) => (init as RequestInit)?.method === "DELETE",
    );
    expect(del?.[0]).toBe("/api/discord/link");
    expect(JSON.parse((del?.[1] as RequestInit).body as string)).toEqual({
      confirm: "DISCONNECT",
    });
    // The card flips to not-connected from the response, with no refetch.
    await waitFor(() => expect(screen.getByTestId("discord-not-connected")).toBeTruthy());
  });

  it("shows the could-not-read state when the status request fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({ ok: false, status: 503, text: async () => "" }) as unknown as Response,
      ),
    );
    render(<DiscordConnectionCard />);
    expect(await screen.findByTestId("discord-load-failed")).toBeTruthy();
  });
});

/**
 * THE EDITOR MOUNT, AND THE STATE THAT WAS BEING DRAWN AS A FAILURE.
 *
 * Owner, signed in as an editor: *"I'm pretty sure the local editor account is
 * not connected to the discord. Why is there no discord connection thing?"*
 * They were not connected — and NOT CONNECTED WAS RENDERING AS AN ERROR.
 * `middleware.ts` confined the editor away from `GET /api/discord/link`, the
 * card's 403 landed in `loadFailed`, and "We could not read your Discord
 * connection just now" replaced the Connect button on every load.
 *
 * The edge half of that fix is pinned in
 * `__tests__/middleware-discord-link-exemption.test.ts`. This half pins the
 * card: on the EDITOR surface the three states stay DISTINCT, and the only one
 * that may ever show the failure copy is a genuine failure.
 */
describe("the EDITOR mount keeps its three states distinct", () => {
  const EDITOR_RETURN_TO = "/editor/settings";
  const origLocation = window.location;

  beforeEach(() => {
    search = "";
    replace.mockReset();
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { ...origLocation, href: "https://app.example.com/editor/settings" },
    });
  });
  afterEach(() => {
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: origLocation,
    });
    vi.unstubAllGlobals();
  });

  it("NOT CONNECTED shows Connect — never the could-not-read copy", async () => {
    // ⛔ THE OWNER'S ACTUAL COMPLAINT. This is the case that must never again
    // render as an error.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            ok: true,
            status: 200,
            text: async () => JSON.stringify(NOT_LINKED),
          }) as unknown as Response,
      ),
    );
    const { container } = render(
      <DiscordConnectionCard returnTo={EDITOR_RETURN_TO} />,
    );
    expect(await screen.findByTestId("discord-connect-button")).toBeTruthy();
    expect(screen.getByTestId("discord-not-connected")).toBeTruthy();
    expect(screen.queryByTestId("discord-load-failed")).toBeNull();
    expect(screen.queryByTestId("discord-loading")).toBeNull();
    expect(container.textContent).not.toMatch(/could not read/i);
  });

  it("a GENUINE failure still shows the could-not-read state, with a retry", async () => {
    // The failure branch is not being weakened — a real 503 from the route's
    // own DB-blip path must still say so rather than inviting a second link.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({ ok: false, status: 503, text: async () => "" }) as unknown as Response,
      ),
    );
    render(<DiscordConnectionCard returnTo={EDITOR_RETURN_TO} />);
    expect(await screen.findByTestId("discord-load-failed")).toBeTruthy();
    expect(screen.queryByTestId("discord-connect-button")).toBeNull();
    expect(screen.queryByTestId("discord-not-connected")).toBeNull();
  });

  it("LOADING is its own state — an unsettled read is not a failure", async () => {
    // A pending request must not borrow the failure copy either, or a slow
    // network would reproduce the same false alarm.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    render(<DiscordConnectionCard returnTo={EDITOR_RETURN_TO} />);
    expect(await screen.findByTestId("discord-loading")).toBeTruthy();
    expect(screen.queryByTestId("discord-load-failed")).toBeNull();
    expect(screen.queryByTestId("discord-connect-button")).toBeNull();
  });

  it("Connect returns to the EDITOR page, so the round-trip is not bounced", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            ok: true,
            status: 200,
            text: async () => JSON.stringify(NOT_LINKED),
          }) as unknown as Response,
      ),
    );
    render(<DiscordConnectionCard returnTo={EDITOR_RETURN_TO} />);
    await userEvent.click(await screen.findByTestId("discord-connect-button"));
    expect(window.location.href).toBe(
      "/api/oauth/discord/link?returnTo=%2Feditor%2Fsettings",
    );
  });
});
