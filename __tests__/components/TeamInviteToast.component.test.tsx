// @vitest-environment jsdom
/**
 * Invite success toast vs email-delivery warning (Bugbot, LOW).
 *
 * The staff-invite UI used to claim "we've emailed them" even when the API
 * reported `emailDelivered:false` + a `warning` — the green line contradicted
 * the amber warning right below it. The fix: when a warning is present, the
 * success line drops the email claim (the warning explains delivery).
 *
 * The message stays UNIFORM for new vs existing accounts in BOTH states —
 * the deliberate Codex anti-enumeration property (commit 1c937b2) — only
 * the delivery claim varies.
 *
 * This guard used to run TWICE against two forked components (the brand team
 * page's inline invite form and CommunityLeadersCard). Both sides now render
 * ONE component (components/org/OrgTeamCard), so the guard is parameterised
 * over `orgKind` instead — same coverage, no fork to drift.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "@/lib/toast-context";

// The card reads the session for the "is this my own row" alert-pref rule.
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "owner-1", role: "BRAND" } },
    status: "authenticated",
  }),
}));

vi.mock("@/components/team/ShareableInviteLink", () => ({
  ShareableInviteLink: () => null,
}));

import { OrgTeamCard, type OrgTeamKind } from "@/components/org/OrgTeamCard";

const WARNING_TEXT =
  "They were added, but the email could not be delivered. If they can't sign in, ask them to use the Forgot password page with this email address.";

const EMPTY_TEAM = { team: [], viewerRole: "OWNER", viewerMembershipRole: "OWNER" };

/**
 * Fetch stub routing the endpoints the card touches. The POST payload is
 * parameterised so tests can flip emailDelivered/warning.
 */
function stubFetch(postPayload: Record<string, unknown>) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "POST") {
        return {
          ok: true,
          json: async () => postPayload,
          // safeJson (lib/safe-json.ts) reads the body via `.text()` first,
          // not `.json()` — a real Response supports both, mock must too.
          text: async () => JSON.stringify(postPayload),
        } as unknown as Response;
      }
      return {
        ok: true,
        json: async () => EMPTY_TEAM,
        text: async () => JSON.stringify(EMPTY_TEAM),
      } as unknown as Response;
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function inviteVia() {
  const user = userEvent.setup();
  const input = await screen.findByPlaceholderText("teammate@example.com");
  await user.type(input, "newcoach@example.com");
  await user.click(screen.getByRole("button", { name: "Add to team" }));
}

function renderCard(orgKind: OrgTeamKind) {
  return render(
    <ToastProvider>
      <OrgTeamCard orgKind={orgKind} />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(["brand", "community"] as const)(
  "Org team card (orgKind=%s) — invite success line",
  (orgKind) => {
    it("claims the email was sent only when delivery succeeded", async () => {
      stubFetch({
        id: "m1",
        email: "newcoach@example.com",
        emailDelivered: true,
      });
      renderCard(orgKind);

      await inviteVia();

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
      renderCard(orgKind);

      await inviteVia();

      await waitFor(() => {
        expect(
          screen.getByText("Added newcoach@example.com to the team."),
        ).toBeInTheDocument();
      });
      // The success line must NOT contradict the amber warning below it.
      expect(screen.queryByText(/we've emailed them/)).not.toBeInTheDocument();
      expect(screen.getByText(WARNING_TEXT)).toBeInTheDocument();
    });
  },
);
