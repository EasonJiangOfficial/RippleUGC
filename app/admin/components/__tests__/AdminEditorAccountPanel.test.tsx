// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AdminEditorAccountPanel } from "../AdminEditorAccountPanel";

const account = {
  id: "editor1", name: "Jamie Editor", email: "editor@example.test", emailVerified: true, accountRole: "CREATOR", adminRole: "USER", adminGrantCount: 0,
  createdAt: "2026-09-01T00:00:00Z", passwordSet: true, signInProviders: ["google"], lastSignInAt: null, trustedDeviceCount: 0,
  sessionsRevokedAt: null, resetCodePending: false, resetLockedUntil: null, discord: null, country: null, locale: null,
  editor: { status: "APPROVED", state: "active", globalScope: true, approvedAt: "2026-09-02T00:00:00Z", appliedAt: "2026-09-01T00:00:00Z", grantedAt: null, onboardingCompletedAt: null },
  payout: { method: "PAYPAL", emailMasked: "e***@example.test", usPerson: null }, taxForm: null,
};
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => (init?.method === "POST" ? { ok: true, temporaryPassword: "Temp-Password-Once-123" } : { account, canResetPassword: true }),
  }));
  vi.stubGlobal("fetch", fetchMock);
});

describe("editor account section", () => {
  it("renders the account details with the password as set, never its value", async () => {
    render(<AdminEditorAccountPanel userId="editor1" />);
    expect(await screen.findByText("Sign-in and password")).toBeInTheDocument();
    expect(screen.getByText("Set")).toBeInTheDocument();
    expect(screen.getByText(/Nobody can read them/)).toBeInTheDocument();
    expect(screen.getByText("Email and password · Google")).toBeInTheDocument();
    expect(screen.getByText("PayPal · e***@example.test")).toBeInTheDocument();
    expect(screen.getByText("Active · Global")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy user ID" })).toBeInTheDocument();
  });

  it("confirms, then shows the temporary password once", async () => {
    render(<AdminEditorAccountPanel userId="editor1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Reset password" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Set temporary password" }));
    expect(await screen.findByTestId("temporary-password")).toHaveTextContent("Temp-Password-Once-123");
    expect(screen.getByText(/Shown once/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST", body: JSON.stringify({ action: "temporary" }) });
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByTestId("temporary-password")).toBeNull();
  });

  it("hides reset for a scoped admin", async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ account, canResetPassword: false }) }));
    render(<AdminEditorAccountPanel userId="editor1" />);
    expect(await screen.findByText("Only a full admin can reset passwords.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset password" })).toBeNull();
  });
});
