// @vitest-environment jsdom
/**
 * Invite success toast vs email-delivery warning (Bugbot, LOW).
 *
 * Both staff-invite UIs (brand team page + community leaders card) used to
 * claim "we've emailed them" even when the API reported
 * `emailDelivered:false` + a `warning` — the green line contradicted the
 * amber warning right below it. The fix: when a warning is present, the
 * success line drops the email claim (the warning explains delivery).
 *
 * The message stays UNIFORM for new vs existing accounts in BOTH states —
 * the deliberate Codex anti-enumeration property (commit 1c937b2) — only
 * the delivery claim varies.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// Brand team page reads the session to decide owner-only controls.
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { role: "BRAND" } },
    status: "authenticated",
  }),
}));

import BrandTeamPage from "@/app/brand/team/page";
import { CommunityLeadersCard } from "@/components/community/CommunityLeadersCard";

const WARNING_TEXT =
  "They were added, but the email could not be delivered. If they can't sign in, ask them to use the Forgot password page with this email address.";

/**
 * Fetch stub routing the two endpoints each component touches. The POST
 * payload is parameterised so tests can flip emailDelivered/warning.
 */
function stubFetch(postPayload: Record<string, unknown>) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST") {
        return {
          ok: true,
          json: async () => postPayload,
        } as unknown as Response;
      }
      if (url.includes("/api/community/team")) {
        return {
          ok: true,
          json: async () => ({ team: [], viewerRole: "OWNER" }),
          // safeJson (lib/safe-json.ts) reads the body via `.text()` first,
          // not `.json()` — a real Response supports both, mock must too.
          text: async () => JSON.stringify({ team: [], viewerRole: "OWNER" }),
        } as unknown as Response;
      }
      return {
        ok: true,
        json: async () => ({ team: [] }),
        text: async () => JSON.stringify({ team: [] }),
      } as unknown as Response;
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function inviteVia(placeholder: string, buttonName: string) {
  const user = userEvent.setup();
  const input = await screen.findByPlaceholderText(placeholder);
  await user.type(input, "newcoach@example.com");
  await user.click(screen.getByRole("button", { name: buttonName }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Brand team page — invite toast", () => {
  it("claims the email was sent only when delivery succeeded", async () => {
    stubFetch({
      id: "m1",
      email: "newcoach@example.com",
      emailDelivered: true,
    });
    render(<BrandTeamPage />);

    await inviteVia("team@example.com", "Invite");

    await waitFor(() => {
      expect(
        screen.getByText(
          "Added newcoach@example.com to the team. We've emailed them.",
        ),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(WARNING_TEXT)).not.toBeInTheDocument();
  });

  it("drops the email claim and shows the warning when delivery failed (Bugbot)", async () => {
    stubFetch({
      id: "m1",
      email: "newcoach@example.com",
      emailDelivered: false,
      warning: WARNING_TEXT,
    });
    render(<BrandTeamPage />);

    await inviteVia("team@example.com", "Invite");

    await waitFor(() => {
      expect(
        screen.getByText("Added newcoach@example.com to the team."),
      ).toBeInTheDocument();
    });
    // The success line must NOT contradict the amber warning below it.
    expect(screen.queryByText(/we've emailed them/)).not.toBeInTheDocument();
    expect(screen.getByText(WARNING_TEXT)).toBeInTheDocument();
  });
});

describe("CommunityLeadersCard — invite toast", () => {
  it("claims the email was sent only when delivery succeeded", async () => {
    stubFetch({
      id: "m1",
      email: "newcoach@example.com",
      emailDelivered: true,
    });
    render(<CommunityLeadersCard />);

    await inviteVia("teammate@example.com", "Add to team");

    await waitFor(() => {
      expect(
        screen.getByText(
          "Added newcoach@example.com to the team. We've emailed them.",
        ),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(WARNING_TEXT)).not.toBeInTheDocument();
  });

  it("drops the email claim and shows the warning when delivery failed (Bugbot)", async () => {
    stubFetch({
      id: "m1",
      email: "newcoach@example.com",
      emailDelivered: false,
      warning: WARNING_TEXT,
    });
    render(<CommunityLeadersCard />);

    await inviteVia("teammate@example.com", "Add to team");

    await waitFor(() => {
      expect(
        screen.getByText("Added newcoach@example.com to the team."),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/we've emailed them/)).not.toBeInTheDocument();
    expect(screen.getByText(WARNING_TEXT)).toBeInTheDocument();
  });
});
