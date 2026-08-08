// @vitest-environment jsdom
/**
 * Component tests for OrgInviteCreatorsCard — the ONE "Invite creators"
 * surface both /brand/creators and /community/creators render.
 *
 * REPLACES (not deletes) the guard that this unification invalidated:
 * components/brand/__tests__/InviteCreatorsCard.test.tsx, whose subject
 * (components/brand/InviteCreatorsCard) was the brand half of the fork. That
 * file locked the ui-card-overflow CLASS CONTRACT of the invite-code row —
 * `truncate` + `min-w-0` on the <code>, `flex-wrap` on the code and link rows —
 * after the row clipped Copy/Regenerate on narrow cards. The same contract is
 * pinned below, now parameterised over `orgKind` so neither side can drift.
 *
 * Also pins the two defects the unification fixed:
 *   - the brand fork had NO sent-invites list at all, so a brand owner could
 *     not see (or chase) a pending invite;
 *   - the shareable code reaches the page the same way on both sides
 *     (`onCodeChange`), which is what the empty-roster "Copy Invite Code" CTA
 *     reads — the community roster had no such CTA.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup } from "@testing-library/react";
import { readFileSync } from "fs";
import path from "path";
import { ToastProvider } from "@/lib/toast-context";

import {
  OrgInviteCreatorsCard,
  canRegenerateInviteCode,
  type OrgInviteKind,
} from "@/components/org/OrgInviteCreatorsCard";

const ORG_KINDS: OrgInviteKind[] = ["brand", "community"];

/** Where each org kind's shareable code comes from (the ONLY path difference). */
const CODE_SOURCE: Record<OrgInviteKind, string> = {
  brand: "/api/brand/campaign",
  community: "/api/community/invites",
};

function invite(over: Record<string, unknown> = {}) {
  return {
    id: "i1",
    email: "pending@example.com",
    status: "PENDING",
    expiresAt: "2099-01-01T00:00:00.000Z",
    acceptedAt: null,
    createdAt: "2024-05-01T00:00:00.000Z",
    expired: false,
    ...over,
  };
}

/**
 * Stub fetch for one org kind: the invites GET returns `invites` and the
 * caller's server-resolved `viewerRole` (plus `inviteCode` on the community
 * side, which is where that route carries it), and the brand campaign GET
 * carries the brand's code.
 *
 * `viewerRole` defaults to OWNER — the seat that may do everything on BOTH
 * sides — so every test that isn't about authority reads the full card.
 */
function stubFetch(
  orgKind: OrgInviteKind,
  invites: unknown[] = [],
  viewerRole: string | null = "OWNER",
) {
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body =
      u === "/api/brand/campaign"
        ? { inviteCode: "CODE1234" }
        : u === "/api/community/invites" && (init?.method ?? "GET") === "GET"
          ? { invites, inviteCode: "CODE1234", viewerRole }
          : u === "/api/brand/invites" && (init?.method ?? "GET") === "GET"
            ? { invites, viewerRole }
            : { invite: { email: "new@example.com" } };
    return {
      ok: true,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderCard(orgKind: OrgInviteKind, onCodeChange?: (c: string | null) => void) {
  return render(
    <ToastProvider>
      <OrgInviteCreatorsCard orgKind={orgKind} onCodeChange={onCodeChange} />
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

describe.each(ORG_KINDS)("OrgInviteCreatorsCard (orgKind=%s)", (orgKind) => {
  it("reads its own org's invites endpoint and resolves the shareable code", async () => {
    const onCodeChange = vi.fn();
    const fetchMock = stubFetch(orgKind);
    renderCard(orgKind, onCodeChange);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u]) => String(u) === `/api/${orgKind}/invites`,
        ),
      ).toBe(true);
    });
    // The code comes from this org's source route...
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([u]) => String(u) === CODE_SOURCE[orgKind]),
      ).toBe(true);
    });
    // ...and is reported up for the page's empty-roster "Copy Invite Code" CTA.
    await waitFor(() => expect(onCodeChange).toHaveBeenCalledWith("CODE1234"));
    expect(await screen.findByText("CODE1234")).toBeInTheDocument();
  });

  it("code element carries truncate + min-w-0, and the code row carries flex-wrap", async () => {
    stubFetch(orgKind);
    renderCard(orgKind);

    const code = await screen.findByText("CODE1234");
    expect(code.tagName).toBe("CODE");
    expect(code.className).toMatch(/truncate/);
    expect(code.className).toMatch(/min-w-0/);

    const codeRow = code.parentElement!;
    expect(codeRow.className).toMatch(/flex-wrap/);
    expect(
      codeRow.contains(screen.getByRole("button", { name: /^copy$/i })),
    ).toBe(true);
    expect(
      codeRow.contains(screen.getByRole("button", { name: /regenerate/i })),
    ).toBe(true);
  });

  it("invite-link row also carries flex-wrap (mirrors the code row treatment)", async () => {
    stubFetch(orgKind);
    renderCard(orgKind);

    const linkLabel = await screen.findByText("Invite Link");
    const linkRow = linkLabel.parentElement!.querySelector(
      ".flex.items-center, .flex.flex-wrap",
    ) as HTMLElement;
    expect(linkRow).toBeTruthy();
    expect(linkRow.className).toMatch(/flex-wrap/);
  });

  it("lists SENT invites with their status — the brand fork showed none at all", async () => {
    stubFetch(orgKind, [
      invite(),
      invite({ id: "i2", email: "gone@example.com", expired: true }),
      invite({
        id: "i3",
        email: "joined@example.com",
        status: "ACCEPTED",
        acceptedAt: "2024-05-02T00:00:00.000Z",
      }),
    ]);
    renderCard(orgKind);

    expect(await screen.findByText("pending@example.com")).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
    expect(screen.getByText("gone@example.com")).toBeInTheDocument();
    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(screen.getByText("joined@example.com")).toBeInTheDocument();
    expect(screen.getByText("Accepted")).toBeInTheDocument();
  });

  it("shows the no-invites zero state when nothing has been sent", async () => {
    stubFetch(orgKind);
    renderCard(orgKind);

    expect(await screen.findByText("No invites yet")).toBeInTheDocument();
  });

  it("explains the invite lifetime and the signup fallback (from the retired brand modal)", async () => {
    stubFetch(orgKind);
    renderCard(orgKind);

    // Both /api/brand/invites and /api/community/invites use the same 7-day
    // INVITE_EXPIRY_MS; the retired InviteCreatorModal was the only surface
    // that said so, and only on the brand side.
    expect(
      await screen.findByText(/invites expire in 7 days/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/prompted to sign up/i)).toBeInTheDocument();
  });

  it("emails an invite through its own org's endpoint", async () => {
    const fetchMock = stubFetch(orgKind);
    renderCard(orgKind);

    const input = await screen.findByPlaceholderText("creator@example.com");
    fireEvent.change(input, { target: { value: "new@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /send invite/i }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([u, init]) =>
          String(u) === `/api/${orgKind}/invites` &&
          (init as RequestInit | undefined)?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({
        email: "new@example.com",
      });
    });
    expect(
      await screen.findByText("Invite sent to new@example.com"),
    ).toBeInTheDocument();
  });
});


/* -------------------------------------------------------------------------- */
/* Rotate authority — the client control may never be looser than the server   */
/* -------------------------------------------------------------------------- */

/**
 * The retired brand invite card enabled Regenerate for ANY brand session once
 * a code loaded — a loaded code is not authority. At the time POST
 * /api/brand/campaign/regenerate-code was guarded by `requireBrandOwner`, so a
 * brand MANAGER was shown an enabled button whose request necessarily 403'd.
 * The unification carried that bug into the SHARED card, which made it the
 * shared contract — so it is fixed here for BOTH lenses at once.
 *
 * The brand route has since been WIDENED to `requireBrandManager` (2026-08
 * owner decision: "only the team can generate an invite link, not the
 * student… community and brand should match"), so a manager is now legitimately
 * shown the control on both lenses. The defect below is unchanged by that: the
 * card must mirror the SERVER, never "a session exists" or "a code loaded".
 *
 * The expectation below is DERIVED FROM THE ROUTE SOURCE, not restated: each
 * rotate route is read from the tree, its single auth guard identified, and
 * the client's visibility rule checked against it. Loosen or tighten a route
 * guard without touching the card and this fails.
 */
const REPO_ROOT = path.join(__dirname, "..", "..", "..");

/** Strip comments so a guard NAMED in prose is never mistaken for a call. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Guards that admit a true OWNER seat only. */
const OWNER_ONLY_GUARDS = [
  "requireBrandOwner",
  "requireCommunityOwner",
  "requireOrgOwner",
] as const;

/** Guards that admit an OWNER *or* a MANAGER seat. */
const OWNER_OR_MANAGER_GUARDS = [
  "requireBrandSession",
  "requireBrandManager",
  "requireOrgSession",
  "requireOrgLeader",
  "requireOrgManager",
  "requireCommunityLeader",
] as const;

const REGENERATE_ROUTE: Record<OrgInviteKind, string> = {
  brand: "app/api/brand/campaign/regenerate-code/route.ts",
  community: "app/api/community/invites/regenerate-code/route.ts",
};

/** Which seats THIS side's rotate route actually admits, read from its source. */
function routeAdmits(orgKind: OrgInviteKind): "OWNER" | "OWNER_OR_MANAGER" {
  const src = stripComments(
    readFileSync(path.join(REPO_ROOT, REGENERATE_ROUTE[orgKind]), "utf8"),
  );
  const called = [...OWNER_ONLY_GUARDS, ...OWNER_OR_MANAGER_GUARDS].filter((g) =>
    new RegExp(`\\b${g}\\s*\\(`).test(src),
  );
  // Exactly one auth guard per route — a route with none (or two) is a finding
  // in its own right and must not be silently interpreted.
  expect(called).toHaveLength(1);
  return (OWNER_ONLY_GUARDS as readonly string[]).includes(called[0])
    ? "OWNER"
    : "OWNER_OR_MANAGER";
}

describe("OrgInviteCreatorsCard · rotate authority mirrors the server", () => {
  it("the two rotate routes now AGREE: the TEAM may rotate on both lenses", () => {
    // INVERTED, deliberately. This assertion used to read `brand → "OWNER"`,
    // `community → "OWNER_OR_MANAGER"` and existed to keep that split visible
    // as an unanswered product question (may a manager invalidate every
    // outstanding invite link?). The product owner answered it in 2026-08 —
    // "only the team can generate an invite link, not the student… community
    // and brand should match" — and the BRAND server was widened to match the
    // community one. Still derived from the route SOURCE, so narrowing either
    // side again turns this red instead of silently re-forking the card.
    expect(routeAdmits("brand")).toBe("OWNER_OR_MANAGER");
    expect(routeAdmits("community")).toBe("OWNER_OR_MANAGER");
    expect(routeAdmits("brand")).toBe(routeAdmits("community"));
  });

  it.each(["brand", "community"] as const)(
    "%s: the client rule agrees with the route guard for every seat",
    (orgKind) => {
      const admits = routeAdmits(orgKind);
      expect(canRegenerateInviteCode(orgKind, "OWNER")).toBe(true);
      expect(canRegenerateInviteCode(orgKind, "MANAGER")).toBe(
        admits === "OWNER_OR_MANAGER",
      );
      // Fail closed on anything the server did not vouch for.
      expect(canRegenerateInviteCode(orgKind, null)).toBe(false);
      expect(canRegenerateInviteCode(orgKind, undefined)).toBe(false);
      expect(canRegenerateInviteCode(orgKind, "EDITOR")).toBe(false);
      expect(canRegenerateInviteCode(orgKind, "VA")).toBe(false);
    },
  );

  it.each(["brand", "community"] as const)(
    "%s: an OWNER is shown Regenerate",
    async (orgKind) => {
      stubFetch(orgKind, [], "OWNER");
      renderCard(orgKind);

      expect(await screen.findByText("CODE1234")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /regenerate/i }),
      ).toBeInTheDocument();
    },
  );

  it.each(["brand", "community"] as const)(
    "%s: a MANAGER is shown Regenerate only when the route admits managers",
    async (orgKind) => {
      stubFetch(orgKind, [], "MANAGER");
      renderCard(orgKind);

      // The card itself still renders — only the rotate control is in question.
      expect(await screen.findByText("CODE1234")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /^copy$/i }),
      ).toBeInTheDocument();

      const shouldSee = routeAdmits(orgKind) === "OWNER_OR_MANAGER";
      expect(
        screen.queryByRole("button", { name: /regenerate/i }) !== null,
      ).toBe(shouldSee);
    },
  );

  it.each(["brand", "community"] as const)(
    "%s: an unvouched session never sees Regenerate (fail closed)",
    async (orgKind) => {
      stubFetch(orgKind, [], null);
      renderCard(orgKind);

      expect(await screen.findByText("CODE1234")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /regenerate/i })).toBeNull();
    },
  );

  it.each(["brand", "community"] as const)(
    "%s: a code loaded is NOT authority — a staff-only seat still never sees Regenerate",
    async (orgKind) => {
      // REPLACES the old "the brand card no longer enables rotate for 'any
      // session with a code'" test, which asserted a brand MANAGER is refused.
      // Managers are now admitted on BOTH lenses by owner decision, so that
      // assertion would have been wrong — but the DEFECT it guarded (a loaded
      // code standing in for authority) is unchanged, and is pinned here for
      // both lenses instead of one. EDITOR / HEAD_EDITOR / VA are the staff
      // seats `requireOrgSession` refuses to resolve as org authority at all.
      for (const seat of ["EDITOR", "HEAD_EDITOR", "VA"]) {
        cleanup();
        stubFetch(orgKind, [], seat);
        renderCard(orgKind);

        // The code IS loaded — the retired rule would have shown the control.
        expect(await screen.findByText("CODE1234")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /regenerate/i })).toBeNull();
        // …and the copy that only makes sense next to the control goes too.
        expect(screen.queryByText(/regenerating invalidates/i)).toBeNull();
      }
    },
  );

  it.each(["brand", "community"] as const)(
    "%s: a creator/student never sees Regenerate — only the team may rotate",
    async (orgKind) => {
      // The owner's decision widened the gate to the TEAM, and stops there:
      // "only the team can generate an invite link, not the student".
      // A member/student session resolves NO org seat, so `viewerRole` is
      // absent and the control fails closed.
      stubFetch(orgKind, [], null);
      renderCard(orgKind);

      expect(await screen.findByText("CODE1234")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /regenerate/i })).toBeNull();
      expect(canRegenerateInviteCode(orgKind, "CREATOR")).toBe(false);
      expect(canRegenerateInviteCode(orgKind, "MEMBER")).toBe(false);
    },
  );
});
