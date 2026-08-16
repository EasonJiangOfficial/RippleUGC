// @vitest-environment jsdom
/**
 * Regression pin (Codex review, 2026-08-14): "existing trial Drive
 * integrations are paused but become impossible to inspect or disconnect."
 *
 * The 2026-08-14 trial-entitlement change moved this component's gate from
 * `isPro || trial.isTrialing` to `proFeaturesAvailable` (false for an active
 * trial). A blanket `pointer-events-none` lock over the WHOLE panel then
 * meant a trial user who connected Drive before that change lost the entire
 * surface: could not see the folder, the paused status, or click Disconnect.
 *
 * The rule: gate the ACTION (connecting/reconfiguring), not the VIEW. This
 * pins the read-only path directly:
 *   - an existing connection renders (folder name, a paused-for-plan status,
 *     an upgrade note) even when `proFeaturesAvailable` is false;
 *   - the section is NOT under the `pointer-events-none` lock class in that
 *     state (jsdom does not enforce CSS pointer-events, so the functional
 *     click alone would not have caught the original bug — the class
 *     assertion is what does);
 *   - Disconnect is clickable and genuinely calls DELETE.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";

const CAMPAIGN_ID = "camp_1";

const CONNECTED_DRIVE_WATCH = {
  id: "watch_1",
  campaignId: CAMPAIGN_ID,
  folderId: "folder_abc",
  folderName: "Trial Creator Uploads",
  rawFolderId: null,
  rawFolderName: null,
  readyFolderId: null,
  readyFolderName: null,
  lastCheckedAt: "2026-08-01T00:00:00.000Z",
  // Raw column still says "active" — the worker's plan re-check SKIPS the
  // import without ever flipping this (see lib/drive/plan-gate.ts). The
  // read-only view must override the display to "Paused" anyway.
  isActive: true,
  scheduleInterval: 180,
  scheduleStartTime: "09:00",
  customTimes: null,
  timezone: "UTC",
  autoApprove: true,
  postToAccountIds: [],
  driveConnected: true,
  tiktokPrivacyLevel: null,
  tiktokAllowComment: true,
  tiktokAllowDuet: true,
  tiktokAllowStitch: true,
  tiktokIsBrandOrganic: false,
  tiktokIsBrandedContent: false,
  youtubePrivacy: null,
  youtubeCategoryId: null,
  youtubeMadeForKids: null,
  igTrialReelType: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

function installFetch(driveWatch: typeof CONNECTED_DRIVE_WATCH | null) {
  let deleted = false;
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";

    if (url.includes("/api/user/plan")) {
      // Trial-funded: server's isProTierFeatureEligible answer is false.
      // 2026-08-15: this component's read-only gate now keys on
      // `softwareFeaturesAvailable`, not `proFeaturesAvailable` (owner ruling:
      // LITE gets every software feature, so `proFeaturesAvailable` narrowed
      // to VA seats no longer decides Drive access). An active/lapsed trial
      // is false on BOTH fields — this persona is unchanged by the ruling.
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            proFeaturesAvailable: false,
            softwareFeaturesAvailable: false,
            isVaManaged: false,
          }),
      } as unknown as Response);
    }
    if (url === "/api/campaigns") {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve([
            { id: CAMPAIGN_ID, name: "Trial Campaign", color: null, connectedAccounts: [] },
          ]),
      } as unknown as Response);
    }
    if (url.includes(`/api/campaigns/${CAMPAIGN_ID}/drive-watch`)) {
      if (method === "DELETE") {
        deleted = true;
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) } as unknown as Response);
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(deleted ? null : driveWatch),
      } as unknown as Response);
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as unknown as Response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("DriveAutoPostSettings — trial user with an existing Drive connection (read-only)", () => {
  it("shows the connected folder and a paused-for-plan status, WITHOUT the pointer-events-none lock", async () => {
    installFetch(CONNECTED_DRIVE_WATCH);
    render(<DriveAutoPostSettings />);

    // Filename rule is at scroll-top, before a campaign is picked.
    expect(screen.getByTestId("drive-filename-caption-rule")).toBeInTheDocument();
    expect(screen.getByText("The file name is the caption")).toBeInTheDocument();

    // Select the campaign — the picker itself must never be locked (view-level
    // navigation, not an action).
    const select = await screen.findByDisplayValue("Select a campaign...");
    fireEvent.change(select, { target: { value: CAMPAIGN_ID } });

    await screen.findByText("Trial Creator Uploads");
    expect(screen.getByText("Paused")).toBeInTheDocument();
    expect(
      screen.getByText(/Auto-posting from Drive needs Pro/i),
    ).toBeInTheDocument();

    const section = screen.getByTestId("drive-folder-section");
    expect(section.className).not.toContain("pointer-events-none");
    expect(section.className).not.toContain("grayscale");

    // Disconnect must be present and NOT gated behind the plan.
    expect(screen.getByTestId("drive-disconnect")).toBeInTheDocument();
    // "Change" (the reconfigure ACTION) must be withheld.
    expect(screen.queryByText("Change")).toBeNull();
  });

  it("Disconnect actually calls DELETE and clears the connection", async () => {
    const fetchMock = installFetch(CONNECTED_DRIVE_WATCH);
    render(<DriveAutoPostSettings />);

    const select = await screen.findByDisplayValue("Select a campaign...");
    fireEvent.change(select, { target: { value: CAMPAIGN_ID } });
    await screen.findByText("Trial Creator Uploads");

    fireEvent.click(screen.getByTestId("drive-disconnect"));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) =>
            String(u).includes(`/api/campaigns/${CAMPAIGN_ID}/drive-watch`) &&
            (init as RequestInit | undefined)?.method === "DELETE",
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Google Drive disconnected."));
    await screen.findByText("Not connected");
  });

  it("a genuinely Pro/Max account keeps the full interactive panel (Change is present)", async () => {
    let planCall = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.includes("/api/user/plan")) {
        planCall += 1;
        // 2026-08-15: `softwareFeaturesAvailable` is what the component's
        // interactive/read-only split now reads — see the note on the
        // trial-funded stub above. A real Pro/Max account is true on both.
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              proFeaturesAvailable: true,
              softwareFeaturesAvailable: true,
              isVaManaged: false,
            }),
        } as unknown as Response);
      }
      if (url === "/api/campaigns") {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve([
              { id: CAMPAIGN_ID, name: "Pro Campaign", color: null, connectedAccounts: [] },
            ]),
        } as unknown as Response);
      }
      if (url.includes(`/api/campaigns/${CAMPAIGN_ID}/drive-watch`) && method !== "DELETE") {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(CONNECTED_DRIVE_WATCH),
        } as unknown as Response);
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as unknown as Response);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<DriveAutoPostSettings />);
    const select = await screen.findByDisplayValue("Select a campaign...");
    fireEvent.change(select, { target: { value: CAMPAIGN_ID } });

    await screen.findByText("Trial Creator Uploads");
    expect(planCall).toBeGreaterThan(0);
    // Real Pro access: status reads the raw isActive flag ("Watching"), and
    // the reconfigure action is present.
    expect(screen.getByText("Watching")).toBeInTheDocument();
    expect(screen.getByText("Change")).toBeInTheDocument();
    const section = screen.getByTestId("drive-folder-section");
    expect(section.className).not.toContain("pointer-events-none");
  });
});
