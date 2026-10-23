// @vitest-environment jsdom
/**
 * PostPlannerTable, phase grouping — EVERY deal group ends with its own
 * "Add video" bar.
 *
 * Owner, 2026-10-23: "there should be add new vid button for every category
 * there isnt one for teamily for some reaosn". The bar used to sit once at the
 * foot of the phase section, after ALL its deal groups, so only the LAST group
 * in a section appeared to have one. Teamily, above another group, had none.
 *
 * Render tests on the REAL table: the bar must be inside each group, POST that
 * group's own deal and the section's phase, survive both Show all states, hide
 * with a collapsed group, and leave the empty-section and flat bars alone.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { ROW_LIMIT_PER_BRAND } from "@/lib/planner/collapse-state";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } = props;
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

vi.mock("@/components/posts/VideoThumbnail", () => ({ VideoThumbnail: () => null }));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({ ReferenceVideoCell: () => null }));

function at(days: number, hour: number): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).toISOString();
}

function campaign(id: string, name: string) {
  return { id, name, color: "#3366ff", brandId: null, brand: null, dailyVideos: 0, driveWatchFolder: null };
}

let seq = 0;
function post(campaignId: string, days = 1, creativePhase = "NOT_STARTED") {
  seq += 1;
  return {
    id: `p-${seq}`,
    status: "SCHEDULED",
    creativePhase,
    description: "",
    scheduledAt: at(days, 9),
    campaignId,
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    script: null,
    ultraScriptDroppedAt: null,
    sortOrder: 10_000 - seq,
    filledFromDriveAt: null,
  };
}

const draftCalls: Array<Record<string, unknown>> = [];

function stubFetch(campaigns: unknown[], posts: unknown[]) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/posts/ensure-daily")) {
      return { ok: true, json: async () => ({ created: 0 }) } as Response;
    }
    if (url.includes("/api/posts/draft")) {
      draftCalls.push(JSON.parse(String(init?.body ?? "{}")));
      // Hang: the board's state after the click is all these tests read.
      await new Promise(() => {});
    }
    if (url.includes("/api/campaigns")) return { ok: true, json: async () => campaigns } as Response;
    if (url.includes("/api/posts")) {
      return { ok: true, json: async () => posts, headers: new Headers() } as Response;
    }
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;
}

const CAMPAIGNS = [campaign("c-teamily", "Teamily"), campaign("c-zeta", "Zeta")];

/** Teamily (sorted first) over ROW_LIMIT_PER_BRAND rows, Zeta below it. */
function overflowBoard() {
  return [
    ...Array.from({ length: ROW_LIMIT_PER_BRAND + 2 }, () => post("c-teamily")),
    post("c-zeta"),
    post("c-zeta"),
  ];
}

const groupEl = (key: string) =>
  document.querySelector(`[data-deal-key="${key}"]`) as HTMLElement;
const notStarted = () => document.getElementById("phase-content-NOT_STARTED") as HTMLElement;
const groupBar = (key: string, phase = "NOT_STARTED") =>
  within(groupEl(key)).queryByTestId(`add-post-footer-${phase}-${key}`);
const barsIn = (el: HTMLElement, phase: string) =>
  el.querySelectorAll(`[data-testid^="add-post-footer-${phase}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  draftCalls.length = 0;
  window.localStorage.clear();
  window.localStorage.setItem("planner:groupMode", "phase");
});

describe("phase grouping — an add bar in every deal group", () => {
  it("[the regression] a section with two deal groups renders two bars, one inside each", async () => {
    stubFetch(CAMPAIGNS, overflowBoard());
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("c-zeta")).toBeTruthy());

    expect(groupBar("c-teamily")).not.toBeNull();
    expect(groupBar("c-zeta")).not.toBeNull();
    // Exactly the two group bars: no extra section-level bar after the groups.
    expect(barsIn(notStarted(), "NOT_STARTED")).toHaveLength(2);
    // Each names its own deal in the deal's own casing (brand.label is
    // lower-cased), so a screen reader can tell them apart.
    expect(groupBar("c-teamily")!.getAttribute("aria-label")).toBe(
      "Add a video in Teamily Not started section",
    );
    // One test id per group: a phase-only id would repeat in the section.
    const ids = Array.from(barsIn(notStarted(), "NOT_STARTED"), (b) => b.getAttribute("data-testid"));
    expect(new Set(ids).size).toBe(2);
  });

  it("each bar POSTs its own deal and the section's phase", async () => {
    stubFetch(CAMPAIGNS, overflowBoard());
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("c-zeta")).toBeTruthy());

    fireEvent.click(groupBar("c-teamily")!);
    await waitFor(() => expect(draftCalls).toHaveLength(1));
    expect(draftCalls[0]).toMatchObject({ campaignId: "c-teamily", creativePhase: "NOT_STARTED" });

    fireEvent.click(groupBar("c-zeta")!);
    await waitFor(() => expect(draftCalls).toHaveLength(2));
    expect(draftCalls[1]).toMatchObject({ campaignId: "c-zeta", creativePhase: "NOT_STARTED" });
  });

  it("a bar in another phase's group carries THAT phase", async () => {
    // Separate render: an outstanding Teamily add above would (correctly)
    // de-dupe a second Teamily add on the same slot.
    stubFetch(CAMPAIGNS, [...overflowBoard(), post("c-zeta", 1, "FILMING"), post("c-teamily", 1, "FILMING")]);
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("c-zeta")).toBeTruthy());

    const filming = document.getElementById("phase-content-FILMING") as HTMLElement;
    const filmingTeamily = filming.querySelector('[data-deal-key="c-teamily"]') as HTMLElement;
    fireEvent.click(within(filmingTeamily).getByTestId("add-post-footer-FILMING-c-teamily"));
    await waitFor(() => expect(draftCalls).toHaveLength(1));
    expect(draftCalls[0]).toMatchObject({ campaignId: "c-teamily", creativePhase: "FILMING" });
  });

  it("pending is per group: the clicked group's bar disables, the other stays live", async () => {
    stubFetch(CAMPAIGNS, overflowBoard());
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("c-zeta")).toBeTruthy());

    fireEvent.click(groupBar("c-teamily")!);
    await waitFor(() => expect(groupBar("c-teamily")).toBeDisabled());
    expect(groupBar("c-zeta")).not.toBeDisabled();
  });

  it("pending is per PHASE too: the same deal's bar in another phase stays live", async () => {
    stubFetch(CAMPAIGNS, [...overflowBoard(), post("c-teamily", 1, "FILMING")]);
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("c-zeta")).toBeTruthy());
    const filming = document.getElementById("phase-content-FILMING") as HTMLElement;
    const filmingBar = () =>
      within(filming).getByTestId("add-post-footer-FILMING-c-teamily");

    fireEvent.click(groupBar("c-teamily")!);
    await waitFor(() => expect(groupBar("c-teamily")).toBeDisabled());
    expect(filmingBar()).not.toBeDisabled();
  });

  it("a brand group mixing two deals POSTs no deal, and its pending is not the no-deal group's", async () => {
    // Accepted behaviour (F2): a row on the wrong deal is worse than one on
    // none, so a mixed brand group never picks. Both it and the no-deal group
    // resolve to "", and the pending state must still tell them apart.
    const brand = { id: "b-1", brandName: "Teamily" };
    const campaigns = [
      { ...campaign("c-a", "Teamily A"), brandId: "b-1", brand },
      { ...campaign("c-b", "Teamily B"), brandId: "b-1", brand },
      campaign("c-zeta", "Zeta"),
    ];
    stubFetch(campaigns, [
      post("c-a"),
      post("c-b"),
      post("c-zeta"),
      post(null as unknown as string),
    ]);
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("uncategorized")).toBeTruthy());

    fireEvent.click(groupBar("b-1")!);
    await waitFor(() => expect(draftCalls).toHaveLength(1));
    expect(draftCalls[0].campaignId).toBeUndefined();
    expect(draftCalls[0]).toMatchObject({ creativePhase: "NOT_STARTED" });
    await waitFor(() => expect(groupBar("b-1")).toBeDisabled());
    expect(groupBar("uncategorized")).not.toBeDisabled();
  });

  it("the no-deal group adds a no-deal row even when the creator has one deal", async () => {
    stubFetch([campaign("c-only", "Only")], [post("c-only"), post(null as unknown as string)]);
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("uncategorized")).toBeTruthy());

    expect(groupBar("uncategorized")!.getAttribute("aria-label")).toBe(
      "Add a video in Uncategorized Not started section",
    );
    fireEvent.click(groupBar("uncategorized")!);
    await waitFor(() => expect(draftCalls).toHaveLength(1));
    // Not "c-only": that row would land in the deal's group, not this one.
    expect(draftCalls[0].campaignId).toBeUndefined();

    // The deal's own group still seeds its deal.
    fireEvent.click(groupBar("c-only")!);
    await waitFor(() => expect(draftCalls).toHaveLength(2));
    expect(draftCalls[1]).toMatchObject({ campaignId: "c-only" });
  });

  it("a group over ROW_LIMIT_PER_BRAND shows its bar in both Show all and Show less", async () => {
    stubFetch(CAMPAIGNS, overflowBoard());
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("c-teamily")).toBeTruthy());

    const showAll = within(groupEl("c-teamily")).getByRole("button", {
      name: `Show all (${ROW_LIMIT_PER_BRAND + 2})`,
    });
    expect(groupBar("c-teamily")).not.toBeNull();
    // The bar comes AFTER the Show all link, not between the rows and it.
    expect(
      showAll.compareDocumentPosition(groupBar("c-teamily")!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(showAll);
    const showLess = await within(groupEl("c-teamily")).findByRole("button", { name: "Show less" });
    expect(groupBar("c-teamily")).not.toBeNull();
    expect(
      showLess.compareDocumentPosition(groupBar("c-teamily")!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("a collapsed group shows no bar; the expanded one keeps its own", async () => {
    stubFetch(CAMPAIGNS, overflowBoard());
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("c-teamily")).toBeTruthy());

    const header = within(groupEl("c-teamily")).getAllByRole("button", { expanded: true })[0];
    fireEvent.click(header);
    await waitFor(() => expect(groupBar("c-teamily")).toBeNull());
    expect(groupBar("c-zeta")).not.toBeNull();
  });

  it("an empty section still shows exactly one bar", async () => {
    stubFetch(CAMPAIGNS, overflowBoard());
    render(<PostPlannerTable onRowClick={() => {}} />);
    await waitFor(() => expect(groupEl("c-teamily")).toBeTruthy());

    const filming = document.getElementById("phase-content-FILMING") as HTMLElement;
    expect(within(filming).getAllByTestId("empty-phase-row-FILMING")).toHaveLength(1);
    expect(barsIn(filming, "FILMING")).toHaveLength(0);
  });
});

describe("flat view — unchanged", () => {
  it("still ends each date section with one bar and no per-deal bars", async () => {
    window.localStorage.setItem("planner:groupMode", "none");
    stubFetch(CAMPAIGNS, overflowBoard());
    render(<PostPlannerTable onRowClick={() => {}} />);

    expect(await screen.findAllByTestId("add-post-footer-upNext")).toHaveLength(1);
    expect(document.querySelector('[data-testid="planner-deal-group"]')).toBeNull();
  });
});
