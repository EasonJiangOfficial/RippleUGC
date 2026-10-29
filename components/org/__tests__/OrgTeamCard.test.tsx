// @vitest-environment jsdom
/**
 * Component tests for OrgTeamCard — the ONE leadership-team surface both
 * /brand/team and /community/team render.
 *
 * REPLACES (not deletes) two forked guards that this unification invalidated:
 *   - components/community/__tests__/CommunityLeadersCard.test.tsx
 *   - the member-row half of app/brand/team/__tests__/page.test.tsx
 * Both asserted the same two things against two different components; they are
 * now asserted ONCE, parameterised over `orgKind`, so the sides cannot drift:
 *   - the member row carries flex-wrap (ui-card-overflow hardening; jsdom
 *     cannot measure layout, so the CLASS CONTRACT is what is locked);
 *   - the owner-only "View as this role" button POSTs the preview-role start
 *     route with the RIGHT orgKind.
 *
 * Plus the three drift defects the unification fixed:
 *   - the community side had NO empty state (a blank card);
 *   - the two sides used different owner gates — the card now trusts ONLY the
 *     server-resolved viewerRole, never `session.user.role === "BRAND"`;
 *   - identical role option sets on both sides.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  cleanup,
} from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from "@/__tests__/helpers/select-field";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    // Deliberately the BRAND org-account session shape: the old brand fork
    // widened its owner gate with `session.user.role === "BRAND"`, so a
    // non-OWNER viewerRole below must STILL hide the owner-only controls.
    data: { user: { id: "owner-1", role: "BRAND" } },
  }),
}));

vi.mock("@/components/team/ShareableInviteLink", () => ({
  ShareableInviteLink: ({ apiBase }: { apiBase: string }) => (
    <div data-testid="shareable-invite-link">{apiBase}</div>
  ),
}));

import { OrgTeamCard, type OrgTeamKind } from "@/components/org/OrgTeamCard";

const ORG_KINDS: OrgTeamKind[] = ["brand", "community"];

function member(over: Record<string, unknown> = {}) {
  return {
    id: "m2",
    userId: "u2",
    name: "Manager Person",
    email: "manager@example.com",
    image: null,
    role: "MANAGER",
    isOwner: false,
    emailOnCreatorAlerts: true,
    ...over,
  };
}

const OWNER_ROW = member({
  id: "m1",
  userId: "owner-1",
  name: "Owner Person",
  email: "owner@example.com",
  role: "OWNER",
  isOwner: true,
  emailOnCreatorAlerts: false,
});

function teamBody(over: Record<string, unknown> = {}) {
  return {
    team: [OWNER_ROW, member()],
    viewerRole: "OWNER",
    viewerMembershipRole: "OWNER",
    ...over,
  };
}

/** Stub fetch: GET returns `body`; the preview-role POST returns `redirect`. */
function stubFetch(body: unknown, redirect = "/dashboard") {
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    if (
      init?.method === "POST" &&
      String(url).includes("/api/org/preview-role")
    ) {
      const payload = { ok: true, redirect };
      return {
        ok: true,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      };
    }
    if (String(url).includes("/settings")) {
      const payload = { editorsMayWorkOutside: true };
      return {
        ok: true,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      };
    }
    return {
      ok: true,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderCard(orgKind: OrgTeamKind) {
  return render(
    <ToastProvider>
      <OrgTeamCard orgKind={orgKind} />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(ORG_KINDS)("OrgTeamCard (orgKind=%s)", (orgKind) => {
  it("member row carries flex-wrap (overflow hardening)", async () => {
    stubFetch(teamBody());
    renderCard(orgKind);

    const managerEmail = await screen.findByText("manager@example.com");
    // Addressed by TEST ID, not by its skin. This used to select
    // `div.rounded-lg.surface-secondary`, which pinned the row's FILL and
    // RADIUS as if they were the contract — they are not; the V2.1 restyle
    // (hairline-divided rows, radius 0) invalidated the selector while leaving
    // the actual defect untouched. REPLACED rather than deleted: the guard is
    // still "the row wraps", and it can still fail, because `flex-wrap` is
    // what stops the role select + trash cluster clipping past the card edge
    // (jsdom cannot measure layout, so the class contract is the guard).
    const row = managerEmail.closest(
      "[data-testid='team-member-row']",
    ) as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.className).toMatch(/flex-wrap/);

    await waitFor(() => {
      expect(screen.getByText("MANAGER")).toBeInTheDocument();
    });
  });

  it("reads the team from its own org's endpoint", async () => {
    const fetchMock = stubFetch(teamBody());
    renderCard(orgKind);

    await screen.findByText("manager@example.com");
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/${orgKind}/team`);
    expect(screen.getByTestId("shareable-invite-link").textContent).toBe(
      `/api/${orgKind}/team`,
    );
  });

  it("shows 'View as this role' on a non-owner row and POSTs the start route with this orgKind", async () => {
    const assignMock = vi.fn();
    Object.defineProperty(window, "location", {
      value: { assign: assignMock },
      writable: true,
    });
    const fetchMock = stubFetch(teamBody(), `/${orgKind}/dashboard`);
    renderCard(orgKind);

    fireEvent.click(
      await screen.findByRole("button", { name: /view as this role/i }),
    );

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u).includes("/api/org/preview-role") &&
          (init as RequestInit | undefined)?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(String(call![0])).toContain(`orgKind=${orgKind}`);
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({
        targetUserId: "u2",
      });
    });
    await waitFor(() =>
      expect(assignMock).toHaveBeenCalledWith(`/${orgKind}/dashboard`),
    );
  });

  it("renders an empty state when the org has no team members (the community fork rendered a blank card)", async () => {
    stubFetch(teamBody({ team: [] }));
    renderCard(orgKind);

    expect(await screen.findByText("No team members yet")).toBeInTheDocument();
  });

  it("offers the SAME invite role options and the SAME per-row role options", async () => {
    stubFetch(teamBody());
    renderCard(orgKind);

    // Owner 2026-10-29 ("the ui need to match"): both role pickers are the
    // app's Radix dropdown now, so the option list is read from the open menu.
    const inviteRole = await screen.findByRole("combobox", {
      name: "Invite role",
    });
    expect(selectedText(inviteRole)).toBe("Manager");
    expect(openOptions(inviteRole).map((o) => o.textContent)).toEqual([
      "Manager",
      "Editor",
      "Head editor",
      "VA",
    ]);
    closeOptions();

    const rowRole = screen.getByRole("combobox", {
      name: "Role for manager@example.com",
    });
    expect(openOptions(rowRole).map((o) => o.textContent)).toEqual([
      "Owner",
      "Manager",
      "Editor",
      "Head editor",
      "VA",
    ]);
    closeOptions();
  });

  // The option list above reads LABELS. These two pin the VALUE each label
  // sends, which the native `.options[].value` check used to cover.
  it("each invite role label POSTs its own role value", async () => {
    const fetchMock = stubFetch(teamBody());
    renderCard(orgKind);
    const posts = () =>
      fetchMock.mock.calls.filter(
        ([u, init]) =>
          String(u) === `/api/${orgKind}/team` &&
          (init as RequestInit | undefined)?.method === "POST",
      );

    const pairs: Array<[string, string]> = [
      ["Editor", "EDITOR"],
      ["Head editor", "HEAD_EDITOR"],
      ["VA", "VA"],
      ["Manager", "MANAGER"],
    ];
    for (const [i, [label, value]] of pairs.entries()) {
      const inviteRole = await screen.findByRole("combobox", {
        name: "Invite role",
      });
      await pickOption(inviteRole, label);
      expect(selectedText(inviteRole)).toBe(label);
      fireEvent.change(screen.getByPlaceholderText("teammate@example.com"), {
        target: { value: "new@example.com" },
      });
      fireEvent.click(screen.getByRole("button", { name: /add to team/i }));
      await waitFor(() => expect(posts()).toHaveLength(i + 1));
      expect(JSON.parse(String((posts()[i][1] as RequestInit).body))).toEqual({
        email: "new@example.com",
        role: value,
      });
    }
  });

  it("each row role label PATCHes its own role value, exactly once per pick", async () => {
    const fetchMock = stubFetch(teamBody());
    renderCard(orgKind);
    const patches = () =>
      fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === "PATCH",
      );

    // MANAGER is the row's current role, so picking it is a no-op (as on a
    // native select); every other value must go out once.
    const pairs: Array<[string, string]> = [
      ["Editor", "EDITOR"],
      ["Head editor", "HEAD_EDITOR"],
      ["VA", "VA"],
      ["Owner", "OWNER"],
    ];
    for (const [i, [label, value]] of pairs.entries()) {
      const rowRole = await screen.findByRole("combobox", {
        name: "Role for manager@example.com",
      });
      await waitFor(() => expect(rowRole).not.toBeDisabled());
      await pickOption(rowRole, label);
      await waitFor(() => expect(patches()).toHaveLength(i + 1));
      expect(String(patches()[i][0])).toBe(`/api/${orgKind}/team/m2`);
      expect(JSON.parse(String((patches()[i][1] as RequestInit).body))).toEqual({
        role: value,
      });
    }
  });

  it("removal goes through a confirm DIALOG, not a native confirm()", async () => {
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmSpy);
    const fetchMock = stubFetch(teamBody());
    renderCard(orgKind);

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove member" }),
    );
    // The dialog, not window.confirm.
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(await screen.findByText("Remove team member?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) =>
            String(u) === `/api/${orgKind}/team/m2` &&
            (init as RequestInit | undefined)?.method === "DELETE",
        ),
      ).toBe(true);
    });
  });

  it("hides owner-only controls when the SERVER says the viewer is not an owner, even for a BRAND-role session", async () => {
    // requireOrgSession caps an org account's teamRole OWNER→MANAGER while a
    // "Preview as a role" cookie is live, and every mutation route gates on
    // that capped role. The old brand fork's `role === "BRAND"` shortcut
    // showed controls the API would 403.
    stubFetch(teamBody({ viewerRole: "MANAGER", viewerMembershipRole: "MANAGER" }));
    renderCard(orgKind);

    await screen.findByText("manager@example.com");
    expect(
      screen.queryByRole("button", { name: "Remove member" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /view as this role/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "Role for manager@example.com" }),
    ).not.toBeInTheDocument();
    // A MANAGER may still invite staff (the API widens invites to managers).
    expect(
      screen.getByRole("combobox", { name: "Invite role" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("editors-may-work-outside-toggle"),
    ).not.toBeInTheDocument();
  });

  it("owners see the outside-work toggle on by default and can turn it off", async () => {
    const fetchMock = stubFetch(teamBody());
    renderCard(orgKind);
    const toggle = await screen.findByTestId("editors-may-work-outside-toggle");
    expect(toggle).toBeInTheDocument();
    expect(
      screen.getByText("Let our editors take outside work"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/cannot claim new marketplace jobs outside this org/i),
    ).toBeInTheDocument();
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) =>
            String(u) === `/api/${orgKind}/settings` &&
            (init as RequestInit | undefined)?.method === "PATCH" &&
            (init as RequestInit).body ===
              JSON.stringify({ editorsMayWorkOutside: false }),
        ),
      ).toBe(true);
    });
  });
});
