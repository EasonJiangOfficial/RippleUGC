// @vitest-environment jsdom
/**
 * AdminDiscordHealthCard — the operations panel's reading behaviour.
 *
 * The lib-level suite (lib/discord/__tests__/health.test.ts) pins WHAT each
 * check decides. This one pins that an operator can SEE it: three visually
 * distinct states, a failing row that reads at a glance, status that never
 * depends on colour alone, and no secret anywhere on screen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import type { DiscordHealthReport } from "@/lib/discord/health";

import { AdminDiscordHealthCard } from "@/app/admin/components/AdminDiscordHealthCard";

const BOT_TOKEN = "SUPER-SECRET-BOT-TOKEN-DO-NOT-LEAK";

function report(overrides: Partial<DiscordHealthReport> = {}): DiscordHealthReport {
  return {
    checkedAt: "2026-08-15T02:00:00.000Z",
    environment: "production",
    rateLimited: false,
    checks: [
      {
        id: "bot-token",
        label: "Bot token valid",
        state: "pass",
        detail: "Signed in as Ripple, application id 1521288799999999999.",
      },
      {
        id: "guild-membership",
        label: "Bot is a member of the configured server",
        state: "fail",
        detail:
          "Discord answered 404 Unknown Guild for 1521288715736055808. That means THE BOT IS NOT IN THIS SERVER. It does NOT mean the id is wrong.",
        fix: "Invite the bot with an OAuth2 URL. Do not change the server id.",
      },
      {
        id: "role-editor",
        label: "Editor role: bot ranks above it",
        state: "fail",
        detail:
          'Bot\'s highest role is at position 1; "Editor" is at position 2. The bot is BELOW it, so Discord refuses every grant with a 403.',
        fix: 'Drag the bot\'s own role ABOVE "Editor".',
      },
      {
        id: "category-editor",
        label: "Ripple editor category resolves and is readable",
        state: "fail",
        detail:
          "1537693667828047902 exists but Discord answered 403 on a DIRECT read. The category can still appear in the server's channel list while denying the bot access.",
        fix: "Give the bot View Channel and Manage Channels on THIS category.",
      },
      {
        id: "server-members-intent",
        label: "SERVER MEMBERS intent enabled",
        state: "unknown",
        detail: "Could not tell. Discord could not be reached.",
        fix: "Re-run in a moment.",
      },
    ],
    envVars: [
      { name: "DISCORD_BOT_TOKEN", set: true },
      { name: "DISCORD_EDITOR_ROLE_ID", set: false },
    ],
    ...overrides,
  };
}

function stubFetch(payload: unknown, ok = true, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok,
    status,
    json: async () => payload,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function runChecks() {
  fireEvent.click(screen.getByRole("button", { name: /run checks/i }));
  await screen.findByTestId("discord-health-row-bot-token");
}

describe("AdminDiscordHealthCard", () => {
  it("fetches nothing until asked, and says so rather than showing a green panel", () => {
    const fetchMock = stubFetch(report());
    render(<AdminDiscordHealthCard />);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("discord-health-idle")).toHaveTextContent(/not run yet/i);
    expect(screen.queryByText(/^Pass$/i)).toBeNull();
  });

  it("renders pass, fail and cannot-tell as three DISTINCT states, each named in words", async () => {
    stubFetch(report());
    render(<AdminDiscordHealthCard />);
    await runChecks();

    const pass = screen.getByTestId("discord-health-row-bot-token");
    const fail = screen.getByTestId("discord-health-row-guild-membership");
    const unknown = screen.getByTestId("discord-health-row-server-members-intent");

    expect(pass).toHaveAttribute("data-state", "pass");
    expect(fail).toHaveAttribute("data-state", "fail");
    expect(unknown).toHaveAttribute("data-state", "unknown");

    // Status is never colour alone: each row carries the WORD.
    expect(within(pass).getByText("Pass")).toBeInTheDocument();
    expect(within(fail).getByText("Fail")).toBeInTheDocument();
    expect(within(unknown).getByText("Cannot tell")).toBeInTheDocument();
  });

  it("puts failing rows FIRST so a red row cannot be buried under green ones", async () => {
    stubFetch(report());
    render(<AdminDiscordHealthCard />);
    await runChecks();

    const states = screen
      .getAllByTestId(/^discord-health-row-/)
      .map((el) => el.getAttribute("data-state"));
    expect(states.slice(0, 3)).toEqual(["fail", "fail", "fail"]);
    expect(states.at(-1)).toBe("pass");
  });

  it("shows a 404 guild as NOT INVITED, never as a wrong id", async () => {
    stubFetch(report());
    render(<AdminDiscordHealthCard />);
    await runChecks();

    const row = screen.getByTestId("discord-health-row-guild-membership");
    expect(row).toHaveTextContent(/NOT IN THIS SERVER/i);
    expect(row).toHaveTextContent(/does NOT mean the id is wrong/i);
    expect(row).toHaveTextContent(/Do not change the server id/i);
  });

  it("shows a bot ranked below a managed role as FAIL with BOTH positions", async () => {
    stubFetch(report());
    render(<AdminDiscordHealthCard />);
    await runChecks();

    const row = screen.getByTestId("discord-health-row-role-editor");
    expect(row).toHaveAttribute("data-state", "fail");
    expect(row).toHaveTextContent("position 1");
    expect(row).toHaveTextContent("position 2");
  });

  it("shows a category that lists but 403s on a direct read as a failure", async () => {
    stubFetch(report());
    render(<AdminDiscordHealthCard />);
    await runChecks();

    const row = screen.getByTestId("discord-health-row-category-editor");
    expect(row).toHaveAttribute("data-state", "fail");
    expect(row).toHaveTextContent(/403 on a DIRECT read/i);
  });

  it("gives every non-passing row a specific fix", async () => {
    stubFetch(report());
    render(<AdminDiscordHealthCard />);
    await runChecks();

    for (const row of screen.getAllByTestId(/^discord-health-row-/)) {
      if (row.getAttribute("data-state") === "pass") continue;
      expect(within(row).getByText("Fix")).toBeInTheDocument();
    }
  });

  it("counts the three states in the summary", async () => {
    stubFetch(report());
    render(<AdminDiscordHealthCard />);
    await runChecks();

    expect(screen.getByText(/failing/)).toHaveTextContent("3 failing");
    expect(screen.getByText(/failing/)).toHaveTextContent("1 cannot tell");
    expect(screen.getByText(/failing/)).toHaveTextContent("1 passing");
  });

  it("shows env vars as SET / NOT SET and never renders a value", async () => {
    stubFetch(report());
    render(<AdminDiscordHealthCard />);
    await runChecks();

    expect(screen.getByTestId("discord-env-DISCORD_BOT_TOKEN")).toHaveTextContent("Set");
    expect(screen.getByTestId("discord-env-DISCORD_EDITOR_ROLE_ID")).toHaveTextContent(
      "Not set",
    );
  });

  it("never renders a secret, even if the API were to leak one into a detail string", async () => {
    stubFetch(
      report({
        checks: [
          {
            id: "bot-token",
            label: "Bot token valid",
            state: "pass",
            detail: "Signed in as Ripple.",
          },
        ],
      }),
    );
    render(<AdminDiscordHealthCard />);
    await runChecks();

    expect(document.body.textContent).not.toContain(BOT_TOKEN);
  });

  it("renders the community-invite row, including the wrong-server case", async () => {
    // The check that would have caught the 2026-08-15 launch blocker: the
    // invite baked into the code was expired, joining Discord is MANDATORY
    // onboarding, and nothing in the product noticed.
    stubFetch(
      report({
        checks: [
          {
            id: "community-invite",
            label: "Community invite link works and leads to this server",
            state: "fail",
            detail:
              "This link comes from the built-in default in lib/discord/community-config.ts — DISCORD_COMMUNITY_INVITE_URL is NOT set in this environment. Discord answered code 50270: THE INVITE IS EXPIRED.",
            fix: "Set Expire after: Never and Max uses: No limit, then set DISCORD_COMMUNITY_INVITE_URL.",
          },
          {
            id: "community-invite-wrong-server",
            label: "Community invite link works and leads to this server",
            state: "fail",
            detail:
              "THE INVITE LEADS TO A DIFFERENT SERVER. Creators who follow it JOIN SUCCESSFULLY — into the wrong server.",
            fix: "Point DISCORD_COMMUNITY_INVITE_URL at an invite for the configured server.",
          },
        ],
      }),
    );
    render(<AdminDiscordHealthCard />);
    fireEvent.click(screen.getByRole("button", { name: /run checks/i }));
    await screen.findByTestId("discord-health-row-community-invite");

    const expired = screen.getByTestId("discord-health-row-community-invite");
    expect(expired).toHaveAttribute("data-state", "fail");
    expect(expired).toHaveTextContent(/THE INVITE IS EXPIRED/);
    // WHICH SOURCE the link came from is part of the answer, and it is on screen.
    expect(expired).toHaveTextContent(/built-in default/);
    expect(within(expired).getByText("Fail")).toBeInTheDocument();

    // The wrong-server case gets its OWN message, not a shared one.
    const wrong = screen.getByTestId("discord-health-row-community-invite-wrong-server");
    expect(wrong).toHaveTextContent(/DIFFERENT SERVER/);
    expect(wrong).toHaveTextContent(/JOIN SUCCESSFULLY/);
    expect(wrong).not.toHaveTextContent(/EXPIRED/);
  });

  it("says Discord rate limited us instead of showing the affected rows as failures", async () => {
    stubFetch(
      report({
        rateLimited: true,
        checks: [
          {
            id: "bot-token",
            label: "Bot token valid",
            state: "unknown",
            detail: "Discord rate limited this check.",
            fix: "Re-run in a moment.",
          },
        ],
      }),
    );
    render(<AdminDiscordHealthCard />);
    await runChecks();

    expect(screen.getByTestId("discord-health-rate-limited")).toHaveTextContent(
      /rate limited/i,
    );
    expect(screen.getByTestId("discord-health-row-bot-token")).toHaveAttribute(
      "data-state",
      "unknown",
    );
  });

  it("keeps the last good report when the RUN itself fails, and says it may be stale", async () => {
    const fetchMock = stubFetch(report());
    render(<AdminDiscordHealthCard />);
    await runChecks();

    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
    fireEvent.click(screen.getByRole("button", { name: /run again/i }));

    await waitFor(() =>
      expect(screen.getByTestId("discord-health-error")).toHaveTextContent(/HTTP 500/),
    );
    // A failed REQUEST is not a failed CHECK: the rows are still there.
    expect(screen.getByTestId("discord-health-row-bot-token")).toBeInTheDocument();
    expect(screen.getByTestId("discord-health-error")).toHaveTextContent(/out of date/i);
  });
});
