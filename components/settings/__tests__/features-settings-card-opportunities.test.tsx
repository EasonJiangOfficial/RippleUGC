// @vitest-environment jsdom
/**
 * FeaturesSettingsCard · the COMMUNITY-only Opportunities toggle (codex #17).
 *
 * The card is SHARED by the brand (/api/brand/settings) and community
 * (/api/community/settings) surfaces. `opportunitiesEnabled` is a COMMUNITY
 * concept: the community mount (showOpportunities) renders the toggle AND puts
 * the field on the PATCH wire; the brand mount (default) does NEITHER — so a
 * brand owner can never even attempt to set it from this card.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { FeaturesSettingsCard } from "@/components/settings/FeaturesSettingsCard";

const fetchMock = vi.fn();

/** Records the JSON body of every PATCH the card issues. */
const patchBodies: Record<string, unknown>[] = [];

function stubFetch(getPayload: Record<string, unknown>) {
  fetchMock.mockImplementation(
    (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        patchBodies.push(JSON.parse(String(init.body)));
        // Echo the request back merged onto the payload, like the real route.
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({ ...getPayload, ...JSON.parse(String(init.body)) }),
        });
      }
      // GET (hydrate) — read via safeJson, which calls res.text().
      return Promise.resolve({
        ok: true,
        text: () => Promise.resolve(JSON.stringify(getPayload)),
      });
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  patchBodies.length = 0;
  vi.stubGlobal("fetch", fetchMock);
});

describe("FeaturesSettingsCard · Opportunities toggle visibility", () => {
  it("renders the Opportunities toggle for the COMMUNITY mount (showOpportunities)", async () => {
    stubFetch({
      roadmapEnabled: true,
      alertsEnabled: true,
      opportunitiesEnabled: true,
    });
    render(
      <FeaturesSettingsCard
        endpoint="/api/community/settings"
        showOpportunities
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByTestId("opportunities-enabled-toggle")).toBeTruthy();
    // The always-on toggles remain present.
    expect(screen.getByTestId("roadmap-enabled-toggle")).toBeTruthy();
    expect(screen.getByTestId("alerts-enabled-toggle")).toBeTruthy();
  });

  it("does NOT render the Opportunities toggle for the BRAND mount (default)", async () => {
    stubFetch({ roadmapEnabled: true, alertsEnabled: true });
    render(<FeaturesSettingsCard endpoint="/api/brand/settings" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId("opportunities-enabled-toggle")).toBeNull();
    // The shared toggles still render on the brand surface.
    expect(screen.getByTestId("roadmap-enabled-toggle")).toBeTruthy();
  });
});

describe("FeaturesSettingsCard · Opportunities is only PUT ON THE WIRE for community (codex #17)", () => {
  it("the COMMUNITY save includes opportunitiesEnabled in the PATCH body", async () => {
    stubFetch({
      roadmapEnabled: true,
      alertsEnabled: true,
      opportunitiesEnabled: true,
    });
    render(
      <FeaturesSettingsCard
        endpoint="/api/community/settings"
        showOpportunities
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /save features/i }));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0]).toHaveProperty("opportunitiesEnabled");
  });

  it("the BRAND save NEVER puts opportunitiesEnabled on the wire (card-layer isolation)", async () => {
    stubFetch({ roadmapEnabled: true, alertsEnabled: true });
    render(<FeaturesSettingsCard endpoint="/api/brand/settings" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /save features/i }));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    // THE ISOLATION: a brand PATCH body carries roadmap/alerts only.
    expect(patchBodies[0]).not.toHaveProperty("opportunitiesEnabled");
    expect(patchBodies[0]).toHaveProperty("roadmapEnabled");
  });
});
