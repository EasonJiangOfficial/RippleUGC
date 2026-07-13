// @vitest-environment jsdom
/**
 * StepBasics — the create moment of the standard create-your-own wizard.
 *
 * Adversarial focus: the POST it fires must carry EXACTLY the legacy form's
 * `{ name, color }` shape (no brandId/userId — so the row can never be an
 * org-root campaign), empty/whitespace names must not create anything, and
 * server rejections (duplicate name, plan cap) must surface without advancing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StepBasics } from "@/components/campaigns/wizard/StepBasics";

interface FetchCall {
  url: string;
  init?: RequestInit;
}

let calls: FetchCall[];

function mockFetch(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return impl(url, init);
    }) as unknown as typeof fetch,
  );
}

const res = (ok: boolean, body: unknown, status = ok ? 201 : 400) =>
  ({ ok, status, json: async () => body }) as Response;

/** A well-formed created-campaign payload the wizard can parse. */
function createdCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: "new1",
    name: "Study Content",
    color: "#2563eb",
    brandId: null,
    userId: "user-123",
    defaultHashtags: null,
    dailyVideos: 1,
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmMinViews: null,
    ...overrides,
  };
}

describe("StepBasics", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("disables Create and fires no POST while the name is empty", async () => {
    mockFetch(async () => res(true, createdCampaign()));
    const onCreated = vi.fn();
    render(<StepBasics onCreated={onCreated} />);

    const button = screen.getByRole("button", { name: /create campaign/i });
    expect(button).toBeDisabled();

    await userEvent.click(button);
    expect(calls).toHaveLength(0);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("does not create for a whitespace-only name", async () => {
    mockFetch(async () => res(true, createdCampaign()));
    const onCreated = vi.fn();
    render(<StepBasics onCreated={onCreated} />);

    await userEvent.type(screen.getByLabelText(/campaign name/i), "   ");
    // Button stays disabled because the trimmed name is empty.
    expect(screen.getByRole("button", { name: /create campaign/i })).toBeDisabled();
    expect(calls).toHaveLength(0);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("POSTs EXACTLY { name, color } (trimmed) — never brandId/userId — then calls onCreated", async () => {
    mockFetch(async () => res(true, createdCampaign()));
    const onCreated = vi.fn();
    render(<StepBasics onCreated={onCreated} />);

    await userEvent.type(
      screen.getByLabelText(/campaign name/i),
      "  Study Content  ",
    );
    await userEvent.click(screen.getByRole("button", { name: /create campaign/i }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));

    // Exactly one POST, to the shared campaign-creation endpoint.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/campaigns");
    expect(calls[0].init?.method).toBe("POST");

    const body = JSON.parse(String(calls[0].init?.body));
    // Legacy shape preserved to the byte: name trimmed, color, and NOTHING else.
    expect(body).toEqual({ name: "Study Content", color: "#2563eb" });
    expect(Object.keys(body).sort()).toEqual(["color", "name"]);
    expect("brandId" in body).toBe(false);
    expect("userId" in body).toBe(false);

    // Parsed campaign is an ordinary creator row: brandId null (never == userId).
    const created = onCreated.mock.calls[0][0];
    expect(created.brandId).toBeNull();
    expect(created.id).toBe("new1");
  });

  it("surfaces a 409 duplicate-name error and does NOT advance", async () => {
    mockFetch(async () =>
      res(false, { error: "A campaign with that name already exists" }, 409),
    );
    const onCreated = vi.fn();
    render(<StepBasics onCreated={onCreated} />);

    await userEvent.type(screen.getByLabelText(/campaign name/i), "Dupe");
    await userEvent.click(screen.getByRole("button", { name: /create campaign/i }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/already exists/i),
    );
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("surfaces a 403 plan-cap error and does NOT advance", async () => {
    mockFetch(async () =>
      res(
        false,
        { error: "Campaign limit reached. Upgrade your plan to add more", upgradeRequired: true },
        403,
      ),
    );
    const onCreated = vi.fn();
    render(<StepBasics onCreated={onCreated} />);

    await userEvent.type(screen.getByLabelText(/campaign name/i), "Over Cap");
    await userEvent.click(screen.getByRole("button", { name: /create campaign/i }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/limit reached/i),
    );
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("recovers from a malformed 2xx body without crashing or advancing", async () => {
    // 200-but-garbage: parseWizardCampaign returns null → user-facing error.
    mockFetch(async () => res(true, { unexpected: true }));
    const onCreated = vi.fn();
    render(<StepBasics onCreated={onCreated} />);

    await userEvent.type(screen.getByLabelText(/campaign name/i), "Weird");
    await userEvent.click(screen.getByRole("button", { name: /create campaign/i }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/unexpected response/i),
    );
    expect(onCreated).not.toHaveBeenCalled();
  });
});
