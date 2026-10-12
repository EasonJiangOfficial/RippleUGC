// @vitest-environment jsdom
/**
 * BUG 2 — a logged-in person who is ALREADY on the team opening the link gets
 * "You're already on <org>'s team", never a false "Joined".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  update: vi.fn(async () => null),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "u1", email: "me@example.com" } },
    status: "authenticated",
    update: mocks.update,
  }),
  signIn: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: mocks.success, error: mocks.error }),
}));

import TeamInviteAcceptPage from "@/app/team-invite/[token]/page";

const META = {
  valid: true,
  reason: null,
  role: "EDITOR",
  orgName: "Acme",
  orgKind: "BRAND",
  editorsExclusiveNotice: null,
};

function stubFetch(acceptBody: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = init?.method === "POST" ? acceptBody : META;
      return { ok: true, json: async () => body } as unknown as Response;
    }),
  );
}

// React 19 `use()` reads an already-fulfilled thenable synchronously.
const params = Object.assign(Promise.resolve({ token: "tok_abcdefgh" }), {
  status: "fulfilled",
  value: { token: "tok_abcdefgh" },
}) as Promise<{ token: string }>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("team-invite page — logged-in join", () => {
  it("toasts the already-member message (not 'Joined') and follows redirectTo", async () => {
    stubFetch({
      success: true,
      alreadyMember: true,
      role: "OWNER",
      redirectTo: "/brand/dashboard",
    });
    render(<TeamInviteAcceptPage params={params} />);
    await userEvent.click(
      await screen.findByRole("button", { name: /join acme/i }),
    );
    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith(
        "You're already on Acme's team",
      ),
    );
    expect(mocks.push).toHaveBeenCalledWith("/brand/dashboard");
  });

  it("still toasts 'Joined' for a fresh join", async () => {
    stubFetch({ success: true, role: "EDITOR", redirectTo: "/editor" });
    render(<TeamInviteAcceptPage params={params} />);
    await userEvent.click(
      await screen.findByRole("button", { name: /join acme/i }),
    );
    await waitFor(() =>
      expect(mocks.success).toHaveBeenCalledWith("Joined Acme!"),
    );
  });

  it("refreshes the session's team claims BEFORE navigating into the new workspace", async () => {
    stubFetch({ success: true, role: "EDITOR", redirectTo: "/editor" });
    render(<TeamInviteAcceptPage params={params} />);
    await userEvent.click(await screen.findByRole("button", { name: /join acme/i }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/editor"));
    expect(mocks.update).toHaveBeenCalled();
    expect(mocks.update.mock.invocationCallOrder[0]).toBeLessThan(mocks.push.mock.invocationCallOrder.at(-1)!);
  });
});
