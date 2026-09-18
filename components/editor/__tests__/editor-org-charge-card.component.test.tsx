// @vitest-environment jsdom
/**
 * Organization charging card — default rate plus a per-video override.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { EditorOrgChargeCard } from "@/components/editor/EditorOrgChargeCard";

const ORG = {
  brandId: "org_a",
  orgName: "Acme",
  creditsPerVideoCents: 500,
  usdCentsPerVideo: 4000,
  creditsPerVideoLabel: "5.00",
  usdPerVideoLabel: "40.00",
  creators: [
    {
      creatorUserId: "u_creator",
      creatorName: "Ada",
      videosEdited: 2,
      creditsCents: 700,
      usdCents: 5000,
      creditsLabel: "7.00",
      usdLabel: "50.00",
      videos: [
        {
          scheduledPostId: "p1",
          title: "Easy cut",
          scheduledAt: "2026-09-01T00:00:00.000Z",
          creditsCents: 200,
          usdCents: 1000,
          creditsLabel: "2.00",
          usdLabel: "10.00",
          usesDefault: false,
        },
        {
          scheduledPostId: "p2",
          title: "Hard cut",
          scheduledAt: "2026-09-02T00:00:00.000Z",
          creditsCents: 500,
          usdCents: 4000,
          creditsLabel: "5.00",
          usdLabel: "40.00",
          usesDefault: true,
        },
      ],
    },
  ],
  totals: {
    videosEdited: 2,
    creditsCents: 700,
    usdCents: 5000,
    creditsLabel: "7.00",
    usdLabel: "50.00",
  },
};

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("EditorOrgChargeCard", () => {
  it("hides when the editor has no organization seats", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ orgs: [] }),
      })),
    );
    const { container } = render(
      <EditorOrgChargeCard onBanner={vi.fn()} />,
    );
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0);
    });
    expect(container.querySelector("[data-testid=editor-org-charge]")).toBeNull();
  });

  it("shows finished videos per creator in credits and USD", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ orgs: [ORG] }),
      })),
    );
    render(<EditorOrgChargeCard onBanner={vi.fn()} />);
    expect(await screen.findByTestId("editor-org-charge")).toBeTruthy();
    expect(screen.getByText("Acme")).toBeTruthy();
    expect(screen.getByText("Ada")).toBeTruthy();
    expect(screen.getByText("Easy cut")).toBeTruthy();
    expect(screen.getByText("Hard cut")).toBeTruthy();
    expect(screen.getAllByText(/7\.00/).length).toBeGreaterThan(0);
  });

  it("saves the session editor's default rates and ignores a foreign id the client never sends", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const href = String(url);
        const body =
          init?.body && typeof init.body === "string"
            ? JSON.parse(init.body)
            : undefined;
        calls.push({ method, url: href, body });
        if (method === "PATCH") {
          return {
            ok: true,
            json: async () => ({
              ok: true,
              orgs: [
                {
                  ...ORG,
                  creditsPerVideoLabel: "7.00",
                  usdPerVideoLabel: "50.00",
                },
              ],
            }),
          };
        }
        return { ok: true, json: async () => ({ orgs: [ORG] }) };
      }),
    );
    const onBanner = vi.fn();
    render(<EditorOrgChargeCard onBanner={onBanner} />);
    expect(await screen.findByLabelText(/Default credits/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Default credits/i), {
      target: { value: "7.00" },
    });
    fireEvent.change(screen.getByLabelText(/Default USD/i), {
      target: { value: "50.00" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save rates/i }));
    await waitFor(() => {
      expect(onBanner).toHaveBeenCalled();
    });
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({
      brandId: "org_a",
      creditsPerVideo: "7.00",
      usdPerVideo: "50.00",
    });
    expect(JSON.stringify(patch?.body)).not.toContain("userId");
  });

  it("saves a cheaper rate on one video", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const href = String(url);
        const body =
          init?.body && typeof init.body === "string"
            ? JSON.parse(init.body)
            : undefined;
        calls.push({ method, url: href, body });
        if (method === "PATCH") {
          return { ok: true, json: async () => ({ ok: true, orgs: [ORG] }) };
        }
        return { ok: true, json: async () => ({ orgs: [ORG] }) };
      }),
    );
    const onBanner = vi.fn();
    render(<EditorOrgChargeCard onBanner={onBanner} />);
    expect(await screen.findByTestId("org-charge-video-p1")).toBeTruthy();
    const credits = document.getElementById(
      "org-charge-video-credits-p1",
    ) as HTMLInputElement;
    fireEvent.change(credits, { target: { value: "1.50" } });
    fireEvent.click(screen.getAllByRole("button", { name: /^Save$/i })[0]);
    await waitFor(() => {
      expect(onBanner).toHaveBeenCalled();
    });
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({
      scheduledPostId: "p1",
      creditsPerVideo: "1.50",
      usdPerVideo: "10.00",
    });
  });
});
