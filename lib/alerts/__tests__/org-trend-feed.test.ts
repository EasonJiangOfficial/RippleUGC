/**
 * Basic merge tests for listOrgTrendAlerts / mark / dismiss routing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockListCreator = vi.hoisted(() => vi.fn());
const mockListEditor = vi.hoisted(() => vi.fn());
const mockListVa = vi.hoisted(() => vi.fn());
const mockListCampaign = vi.hoisted(() => vi.fn());
const mockMarkCreator = vi.hoisted(() => vi.fn());
const mockMarkEditor = vi.hoisted(() => vi.fn());
const mockMarkVa = vi.hoisted(() => vi.fn());
const mockMarkCampaign = vi.hoisted(() => vi.fn());
const mockDismissCreator = vi.hoisted(() => vi.fn());
const mockDismissEditor = vi.hoisted(() => vi.fn());
const mockDismissVa = vi.hoisted(() => vi.fn());
const mockDismissCampaign = vi.hoisted(() => vi.fn());

vi.mock("@/lib/alerts/creator-trends/queries", () => ({
  listCreatorTrendAlerts: mockListCreator,
  markCreatorTrendAlertRead: mockMarkCreator,
  dismissCreatorTrendAlert: mockDismissCreator,
  ALERT_VISIBILITY_DAYS: 14,
  ALERT_MAX_LIMIT: 50,
  ALERT_DEFAULT_LIMIT: 20,
  SNOOZE_DEFAULT_DAYS: 7,
  SNOOZE_MIN_DAYS: 1,
  SNOOZE_MAX_DAYS: 30,
}));

vi.mock("@/lib/alerts/editor-trends/queries", () => ({
  listEditorTrendAlerts: mockListEditor,
  markEditorTrendAlertRead: mockMarkEditor,
  dismissEditorTrendAlert: mockDismissEditor,
}));

vi.mock("@/lib/alerts/va-trends/queries", () => ({
  listVaTrendAlerts: mockListVa,
  markVaTrendAlertRead: mockMarkVa,
  dismissVaTrendAlert: mockDismissVa,
}));

vi.mock("@/lib/alerts/campaign-trends/queries", () => ({
  listCampaignTrendAlerts: mockListCampaign,
  markCampaignTrendAlertRead: mockMarkCampaign,
  dismissCampaignTrendAlert: mockDismissCampaign,
}));

import {
  listOrgTrendAlerts,
  markOrgTrendAlertRead,
  dismissOrgTrendAlert,
} from "@/lib/alerts/org-trend-feed";

beforeEach(() => {
  vi.clearAllMocks();
  mockListCreator.mockResolvedValue({
    alerts: [
      {
        id: "c1",
        creatorId: "creator-a",
        creatorName: "Alice",
        creatorImage: null,
        alertType: "MOMENTUM_SURGE",
        severity: "WIN",
        group: "WINS",
        title: "Surge",
        message: "Up",
        context: null,
        readAt: null,
        dismissedAt: null,
        lastTriggeredAt: "2026-06-10T10:00:00.000Z",
        createdAt: "2026-06-10T10:00:00.000Z",
      },
    ],
    unreadCount: 1,
    total: 1,
    page: 1,
    limit: 20,
  });
  mockListEditor.mockResolvedValue({
    alerts: [
      {
        id: "e1",
        editorId: "editor-a",
        editorName: "Eve",
        editorImage: null,
        alertType: "EDITOR_THROUGHPUT_STRONG",
        severity: "WIN",
        group: "WINS",
        title: "Strong",
        message: "Fast",
        context: { videosEdited7d: 5 },
        readAt: null,
        dismissedAt: null,
        lastTriggeredAt: "2026-06-11T10:00:00.000Z",
        createdAt: "2026-06-11T10:00:00.000Z",
      },
    ],
    unreadCount: 2,
    total: 1,
    page: 1,
    limit: 20,
  });
  mockListVa.mockResolvedValue({
    alerts: [
      {
        id: "v1",
        vaId: "va-a",
        vaName: "Vera",
        vaImage: null,
        alertType: "VA_WARMUP_STRONG",
        severity: "WIN",
        group: "WINS",
        title: "Strong warmups",
        message: "Great pace",
        context: { warmupCompleted7d: 12 },
        readAt: null,
        dismissedAt: null,
        lastTriggeredAt: "2026-06-12T10:00:00.000Z",
        createdAt: "2026-06-12T10:00:00.000Z",
      },
    ],
    unreadCount: 1,
    total: 1,
    page: 1,
    limit: 20,
  });
  mockListCampaign.mockResolvedValue({
    alerts: [
      {
        id: "cmp1",
        campaignId: "campaign-a",
        campaignName: "Summer Drop",
        campaignImage: null,
        creatorId: "creator-a",
        alertType: "UNDER_DELIVERY",
        severity: "WARN",
        group: "NEEDS_ATTENTION",
        title: "Campaign Summer Drop delivered 3 of 14 expected videos this week",
        message: "Behind pace",
        context: { publishedCount: 3, expectedCount: 14, dailyVideos: 2 },
        readAt: null,
        dismissedAt: null,
        lastTriggeredAt: "2026-06-13T10:00:00.000Z",
        createdAt: "2026-06-13T10:00:00.000Z",
      },
    ],
    unreadCount: 1,
    total: 1,
    page: 1,
    limit: 20,
  });
  mockMarkCreator.mockResolvedValue("not-found");
  mockMarkEditor.mockResolvedValue("not-found");
  mockMarkVa.mockResolvedValue("not-found");
  mockMarkCampaign.mockResolvedValue("ok");
  mockDismissCreator.mockResolvedValue("not-found");
  mockDismissEditor.mockResolvedValue("not-found");
  mockDismissVa.mockResolvedValue("not-found");
  mockDismissCampaign.mockResolvedValue("ok");
});

describe("listOrgTrendAlerts", () => {
  it("merges creator + editor + VA + campaign alerts newest-first and tags subjectKind", async () => {
    const res = await listOrgTrendAlerts("brand-1", {
      status: "all",
      group: "all",
      page: 1,
      limit: 20,
      includeDismissed: false,
    });
    expect(res.alerts).toHaveLength(4);
    expect(res.alerts[0].subjectKind).toBe("campaign");
    expect(res.alerts[1].subjectKind).toBe("va");
    expect(res.alerts[2].subjectKind).toBe("editor");
    expect(res.alerts[3].subjectKind).toBe("creator");
    expect(res.unreadCount).toBe(5);
    expect(res.total).toBe(4);
  });
});

describe("markOrgTrendAlertRead", () => {
  it("tries creator then editor then VA then campaign table, in order", async () => {
    expect(await markOrgTrendAlertRead("brand-1", "cmp1")).toBe("ok");
    expect(mockMarkCreator).toHaveBeenCalledBefore(mockMarkEditor);
    expect(mockMarkEditor).toHaveBeenCalledBefore(mockMarkVa);
    expect(mockMarkVa).toHaveBeenCalledBefore(mockMarkCampaign);
  });

  it("returns not-found when no table has a matching row", async () => {
    mockMarkCampaign.mockResolvedValue("not-found");
    expect(await markOrgTrendAlertRead("brand-1", "missing")).toBe("not-found");
  });
});

describe("dismissOrgTrendAlert", () => {
  it("tries creator then editor then VA then campaign table, in order", async () => {
    expect(await dismissOrgTrendAlert("brand-1", "cmp1")).toBe("ok");
    expect(mockDismissCreator).toHaveBeenCalledBefore(mockDismissEditor);
    expect(mockDismissEditor).toHaveBeenCalledBefore(mockDismissVa);
    expect(mockDismissVa).toHaveBeenCalledBefore(mockDismissCampaign);
  });

  it("returns not-found when no table has a matching row", async () => {
    mockDismissCampaign.mockResolvedValue("not-found");
    expect(await dismissOrgTrendAlert("brand-1", "missing")).toBe("not-found");
  });
});
