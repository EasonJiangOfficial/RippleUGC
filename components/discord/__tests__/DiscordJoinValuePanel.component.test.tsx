// @vitest-environment jsdom
/**
 * DiscordJoinValuePanel — the creator join step's argument, and its status.
 *
 * ═══ THE ONE FAILURE THIS FILE EXISTS TO PREVENT ═══════════════════════════
 * Telling a creator "you're in, your channels are open" when no channel was
 * created. Membership and provisioning are two separate facts with two separate
 * failure modes, and this panel is the only place they are rendered together,
 * so every combination is asserted rather than assumed.
 *
 * The status is also asserted as TEXT, not as a colour. The V2 spec's status
 * treatment is a 7px square dot plus a micro mono caps label; the label is what
 * carries the meaning, and a reader who cannot distinguish the dot colours must
 * still get the state.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import {
  DiscordJoinValuePanel,
  resolveJoinStatus,
} from "@/components/discord/DiscordJoinValuePanel";
import type { CreatorDiscordJoinGateView } from "@/lib/creator/onboarding-roadmap-shared";

const INVITE = "https://discord.gg/example";

function gate(over: Partial<CreatorDiscordJoinGateView>): CreatorDiscordJoinGateView {
  return {
    allowed: false,
    reason: "not_in_guild",
    message: "Join the Ripple Discord with the account you connected.",
    joinUrl: INVITE,
    actionLabel: "Join the Discord",
    userActionable: true,
    channels: "unknown",
    channelMessage: null,
    ...over,
  };
}

afterEach(cleanup);

// ───────────────────────────────────────────────────────────────────────────
describe("resolveJoinStatus — membership first, then the channels", () => {
  it("a joined creator with both channels reads CHANNELS OPEN", () => {
    const s = resolveJoinStatus(
      gate({ allowed: true, reason: "member", channels: "ready", channelMessage: "open" }),
    );
    expect(s.label).toBe("Channels open");
    expect(s.tone).toBe("success");
  });

  it("a joined creator whose channels are still coming reads OPENING, not OPEN", () => {
    // The reconciler runs every ten minutes, so this window is normal, not an
    // error — but it is emphatically not "done".
    const s = resolveJoinStatus(
      gate({ allowed: true, reason: "member", channels: "pending", channelMessage: "soon" }),
    );
    expect(s.label).toBe("Opening channels");
    expect(s.label).not.toBe("Channels open");
  });

  it("a joined creator whose provisioning FAILED reads COULD NOT OPEN, never success", () => {
    const s = resolveJoinStatus(
      gate({ allowed: true, reason: "member", channels: "failed", channelMessage: "nope" }),
    );
    expect(s.label).toBe("Could not open");
    expect(s.tone).toBe("danger");
  });

  it("a deployment that cannot provision at all says so instead of promising forever", () => {
    // The half-configured state: bot token + guild id set (membership works)
    // but no DISCORD_COMMUNITY_STAFF_ROLE_IDS, so the sweep is a permanent
    // no-op. "Opening your channels" here would never come true.
    const s = resolveJoinStatus(
      gate({ allowed: true, reason: "member", channels: "unavailable", channelMessage: "off" }),
    );
    expect(s.label).toBe("Channels not enabled");
    expect(s.tone).toBe("warning");
  });

  it("a joined creator with an UNKNOWN channel state reports the membership only", () => {
    const s = resolveJoinStatus(
      gate({ allowed: true, reason: "member", channels: "unknown", channelMessage: null }),
    );
    expect(s.label).toBe("Joined");
    // It must not invent a channel it knows nothing about.
    expect(s.label).not.toMatch(/channel/i);
  });

  it("NEVER SAYS 'NOT JOINED' WHEN WE SIMPLY COULD NOT CHECK", () => {
    // `userActionable` is the branch, not `reason`. A missing bot token, a 429
    // and a Discord outage are ours, and accusing a creator who IS in the
    // server is the failure this whole lane was built to remove.
    for (const reason of ["bot_misconfigured", "rate_limited", "unreachable"]) {
      const s = resolveJoinStatus(gate({ allowed: false, reason, userActionable: false }));
      expect(s.label, reason).toBe("Cannot check");
      expect(s.label, reason).not.toBe("Not joined");
    }
  });

  it("an unconfigured deployment reads NOT ENABLED, which is about us, not them", () => {
    const s = resolveJoinStatus(
      gate({ allowed: false, reason: "not_configured", userActionable: false }),
    );
    expect(s.label).toBe("Not enabled");
  });

  it("the two outcomes a creator can fix read NOT JOINED", () => {
    for (const reason of ["not_linked", "not_in_guild"]) {
      const s = resolveJoinStatus(gate({ allowed: false, reason, userActionable: true }));
      expect(s.label, reason).toBe("Not joined");
    }
  });

  it("every label is distinct — the state is legible from the word alone", () => {
    const labels = [
      resolveJoinStatus(gate({ allowed: true, reason: "member", channels: "ready" })).label,
      resolveJoinStatus(gate({ allowed: true, reason: "member", channels: "pending" })).label,
      resolveJoinStatus(gate({ allowed: true, reason: "member", channels: "failed" })).label,
      resolveJoinStatus(gate({ allowed: true, reason: "member", channels: "unavailable" })).label,
      resolveJoinStatus(gate({ allowed: true, reason: "member", channels: "unknown" })).label,
      resolveJoinStatus(gate({ allowed: false, reason: "not_in_guild", userActionable: true })).label,
      resolveJoinStatus(gate({ allowed: false, reason: "unreachable", userActionable: false })).label,
      resolveJoinStatus(gate({ allowed: false, reason: "not_configured", userActionable: false })).label,
    ];
    expect(new Set(labels).size).toBe(labels.length);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("DiscordJoinValuePanel — what it renders", () => {
  it("renders NOTHING when the gate is unresolved — it never guesses a state", () => {
    const { container } = render(<DiscordJoinValuePanel gate={null} />);
    expect(container.firstChild).toBeNull();
  });

  it("⛔ does NOT describe the channels - it asks for the one thing to do", () => {
    // ⚠️ SUPERSEDED 2026-08-31. This used to assert BOTH channel rows rendered,
    // named, each carrying "nobody else in the server can see it". Owner, on
    // the rendered card: *"it looks too fucking chunky. Get rid of the part
    // talking about the editor channel and support channel. Just mention
    // connecting to Discord. The creator will see the channels themselves once
    // they join"*.
    //
    // The rule the old test was reaching for still holds and is asserted below:
    // the card must carry the WAY FORWARD. What changed is that two paragraphs
    // of promise are not how you earn one click.
    render(<DiscordJoinValuePanel gate={gate({})} />);
    expect(screen.queryByText("Support")).toBeNull();
    expect(screen.queryByText("Editing")).toBeNull();
    expect(screen.queryByText(/nobody else in the server can see it/i)).toBeNull();
    // Still says which feature this is, and still offers the action. The
    // header is asserted through the panel's own element rather than by text:
    // "Ripple Discord" also appears in `gate.message`, so a bare text query is
    // ambiguous and would pass on the message alone even if the header went.
    const panel = screen.getByTestId("discord-join-value-panel");
    expect(panel.querySelector("header")?.textContent).toMatch(/ripple discord/i);
    expect(screen.getByTestId("discord-join-status-detail")).toBeTruthy();
  });

  it("states exactly what the overwrites grant, and names nobody who cannot read", () => {
    // ⚠️ RE-KEYED TWICE, SAME RULE BOTH TIMES: say what the overwrites grant.
    // On 2026-08-14 the owner's DISCORD_COMMUNITY_STAFF_ROLE_IDS included the
    // EDITOR role, so this row named editors outright. On 2026-08-15 he removed
    // it — the list is the Admin role alone — so naming editors became wrong in
    // the OTHER direction, telling a creator their editor reads a room the
    // editor cannot open.
    // ⚠️ The POSITIVE half of this test is gone with the channel rows
    // (2026-08-31). The NEGATIVE half is the half that ever protected anyone,
    // and it now holds trivially but must keep holding: a card that names a
    // reader who cannot actually open the room is the bug this test was
    // re-keyed twice to prevent. Re-adding channel prose without re-checking
    // DISCORD_COMMUNITY_STAFF_ROLE_IDS is how it comes back.
    render(<DiscordJoinValuePanel gate={gate({})} />);
    expect(screen.queryByText(/editor who works on your videos/i)).toBeNull();
    expect(screen.queryByText(/only you and the ripple team/i)).toBeNull();
  });

  it("shows the argument even when provisioning FAILED — they should know what is missing", () => {
    render(
      <DiscordJoinValuePanel
        gate={gate({ allowed: true, reason: "member", channels: "failed", channelMessage: "we could not open them" })}
      />,
    );
    // The channel rows are gone, so what "they should know what is missing"
    // means is now exactly this: the failure sentence itself, verbatim.
    expect(screen.queryByText("Support")).toBeNull();
    expect(screen.getByText("we could not open them")).toBeTruthy();
  });

  it("exposes the membership AND channel state as data attributes for the surface", () => {
    render(
      <DiscordJoinValuePanel
        gate={gate({ allowed: true, reason: "member", channels: "pending", channelMessage: "soon" })}
      />,
    );
    const panel = screen.getByTestId("discord-join-value-panel");
    expect(panel.getAttribute("data-channels")).toBe("pending");
    expect(panel.getAttribute("data-reason")).toBe("member");
    expect(panel.getAttribute("data-status")).toBe("Opening channels");
  });

  it("offers the way forward in EVERY state, JOINED included", () => {
    /**
     * ⛳ REVERSED 2026-09-05, and the sentence it replaces is the ruling. This
     * case used to say the panel offered a CTA *only* while the gate was
     * closed, on the reasoning that *"a member with open channels has nothing
     * left to do"*. Owner, on the Max account: *"dont mark it as done on the
     * max account I need to reconnect to the discord."* A link that is
     * technically live is exactly the one that needs re-running, and there was
     * nowhere in the product to re-run it from.
     */
    const { rerender } = render(<DiscordJoinValuePanel gate={gate({})} />);
    expect(screen.getByTestId("discord-join-action-join")).toBeTruthy();

    rerender(
      <DiscordJoinValuePanel
        gate={gate({ allowed: true, reason: "member", channels: "ready", channelMessage: "open" })}
      />,
    );
    expect(screen.getByTestId("discord-join-action-reconnect")).toBeTruthy();
    // No room handed over ⇒ no button. See below.
    expect(screen.queryByTestId("discord-join-action-channel")).toBeNull();
  });

  it("adds the channel deep link only once the room actually exists", () => {
    // ⚠️ NULL IS THE COMMON ANSWER AND IS NOT AN ERROR: the sweep that opens a
    // creator's room runs on a different service, so a confirmed member can be
    // roomless for minutes. Rendering one anyway is `discord.com/channels/null/null`.
    const joined = gate({ allowed: true, reason: "member", channels: "ready" });
    const { rerender } = render(<DiscordJoinValuePanel gate={joined} channelUrl={null} />);
    expect(screen.queryByTestId("discord-join-action-channel")).toBeNull();

    rerender(
      <DiscordJoinValuePanel
        gate={joined}
        channelUrl="https://discord.com/channels/111/222"
      />,
    );
    const link = screen.getByTestId("discord-join-action-channel");
    expect(link.getAttribute("href")).toBe("https://discord.com/channels/111/222");
    expect(link.getAttribute("target")).toBe("_blank");
    // A ready room has one action; account relinking remains in Settings.
    expect(screen.queryByTestId("discord-join-action-reconnect")).toBeNull();
    expect(screen.getByTestId("discord-join-actions").querySelectorAll("a,button")).toHaveLength(1);
  });

  it.each(["pending", "failed", "unavailable", "unknown"] as const)("keeps one reconnect action for %s channels even with an old URL", (channels) => {
    render(<DiscordJoinValuePanel gate={gate({ allowed: true, reason: "member", channels })} channelUrl="https://discord.com/channels/111/222" />);
    expect(screen.getByTestId("discord-join-action-reconnect")).toBeTruthy();
    expect(screen.queryByTestId("discord-join-action-channel")).toBeNull();
    expect(screen.getByTestId("discord-join-actions").querySelectorAll("a,button")).toHaveLength(1);
  });

  it("does NOT print the server's sentence twice when the gate is closed", () => {
    // The blocked state's sentence IS `gate.message`, and the reused notice
    // renders it verbatim alongside the one right CTA. Printing it above as
    // well would say the same thing twice in two boxes.
    const message = "Join the Ripple Discord with the account you connected.";
    render(<DiscordJoinValuePanel gate={gate({ message })} />);
    expect(screen.getAllByText(message)).toHaveLength(1);
  });

  it("sends a NOT-LINKED creator to the link route, not to the guild invite", () => {
    // Inherited from the reused AutoEditGateNoticeBody, asserted here because
    // this panel is a new entry point to it: the invite cannot fix "we do not
    // know which Discord account is yours".
    render(
      <DiscordJoinValuePanel
        gate={gate({ reason: "not_linked", actionLabel: "Connect Discord", userActionable: true })}
      />,
    );
    const cta = screen.getByText("Connect Discord").closest("a");
    expect(cta?.getAttribute("href")).toBe("/api/oauth/discord/link");
    expect(cta?.getAttribute("href")).not.toBe(INVITE);
  });

  it("offers NO join/connect link when the block is ours to fix", () => {
    render(
      <DiscordJoinValuePanel
        gate={gate({ reason: "bot_misconfigured", userActionable: false })}
        onRetry={() => {}}
      />,
    );
    expect(screen.queryByText("Join the Discord")).toBeNull();
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("uses no filled pill and keeps radius 0 on the frame (V2 spec)", () => {
    render(<DiscordJoinValuePanel gate={gate({})} />);
    const panel = screen.getByTestId("discord-join-value-panel");
    expect(panel.className).not.toMatch(/rounded-full/);
    expect(panel.className).not.toMatch(/rounded-(sm|md|lg|xl|2xl)/);
  });
});
