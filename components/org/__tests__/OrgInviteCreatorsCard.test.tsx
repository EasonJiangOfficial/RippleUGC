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
import { ToastProvider } from "@/lib/toast-context";

import {
  OrgInviteCreatorsCard,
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
 * Stub fetch for one org kind: the invites GET returns `invites` (plus
 * `inviteCode` on the community side, which is where that route carries it),
 * and the brand campaign GET carries the brand's code.
 */
function stubFetch(orgKind: OrgInviteKind, invites: unknown[] = []) {
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body =
      u === "/api/brand/campaign"
        ? { inviteCode: "CODE1234" }
        : u === "/api/community/invites" && (init?.method ?? "GET") === "GET"
          ? { invites, inviteCode: "CODE1234" }
          : u === "/api/brand/invites" && (init?.method ?? "GET") === "GET"
            ? { invites }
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
