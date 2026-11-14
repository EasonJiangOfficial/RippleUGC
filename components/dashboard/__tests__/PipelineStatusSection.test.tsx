// @vitest-environment jsdom
/**
 * "Videos by status" on /dashboard (owner 2026-11-14). Fetch is mocked; pins
 * counts, the deal picker refetch, pill → list, deal row → filter (No deal
 * included), stale-response and deal-change guards, payload validation, the
 * truncated-phase line, and the empty and error states.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { PipelineStatusSection } from "../PipelineStatusSection";
import {
  emptyPipelineCounts,
  type CreatorPipelineResponse,
  type PipelineVideo,
} from "@/lib/dashboard/pipeline-types";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const video = (id: string, phase: PipelineVideo["phase"], campaignId: string | null, campaignName: string): PipelineVideo => ({
  id,
  title: `Video ${id}`,
  campaignId,
  campaignName,
  phase,
  status: "DRAFT",
  scheduledAt: "2026-11-10T15:00:00.000Z",
  thumbnailUrl: null,
});

function allDeals(): CreatorPipelineResponse {
  return {
    counts: { ...emptyPipelineCounts(), NOT_STARTED: 2, FILMING: 1, POSTED: 1 },
    total: 4,
    campaigns: [
      { campaignId: "c1", campaignName: "Acme", counts: { ...emptyPipelineCounts(), NOT_STARTED: 2, FILMING: 1 }, total: 3 },
      { campaignId: null, campaignName: "No deal", counts: { ...emptyPipelineCounts(), POSTED: 1 }, total: 1 },
    ],
    videos: [
      video("v1", "NOT_STARTED", "c1", "Acme"),
      video("v2", "NOT_STARTED", "c1", "Acme"),
      video("v3", "FILMING", "c1", "Acme"),
      video("v4", "POSTED", null, "No deal"),
    ],
    truncatedPhases: [],
  };
}

function acmeOnly(): CreatorPipelineResponse {
  const base = allDeals();
  return {
    ...base,
    counts: { ...emptyPipelineCounts(), NOT_STARTED: 2, FILMING: 1 },
    total: 3,
    videos: base.videos.filter((v) => v.campaignId === "c1"),
  };
}

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const OPTIONS = [{ id: "c1", name: "Acme" }];

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async (url: string) =>
    ok(url.includes("campaignId=c1") ? acmeOnly() : allDeals()),
  );
  vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);
});

const listTitles = () =>
  within(screen.getByTestId("pipeline-video-list"))
    .getAllByRole("link")
    .map((a) => a.getAttribute("href"));

describe("PipelineStatusSection", () => {
  it("renders the phase counts and the per-deal rows", async () => {
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    const notStarted = await screen.findByTestId("pipeline-pill-NOT_STARTED");
    expect(notStarted).toHaveTextContent("Not started2");
    expect(screen.getByTestId("pipeline-pill-FILMING")).toHaveTextContent("Filming1");
    expect(screen.getByTestId("pipeline-pill-EDITING")).toBeDisabled();
    expect(screen.getByText("Your planner videos by status · 4 total")).toBeInTheDocument();
    // The first phase with videos is selected by default.
    expect(notStarted).toHaveAttribute("aria-pressed", "true");
    expect(listTitles()).toEqual(["/posts/v1", "/posts/v2"]);
    // "No deal" is a row like the others.
    expect(screen.getAllByTestId("pipeline-deal-row").map((row) => row.textContent)).toEqual(["Acme3", "No deal1"]);
    expect(fetchMock).toHaveBeenCalledWith("/api/dashboard/pipeline");
  });

  it("the deal picker refetches with campaignId", async () => {
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    await screen.findByTestId("pipeline-pill-NOT_STARTED");
    const trigger = screen.getByRole("combobox", { name: "Videos by status UGC deal filter" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    const acme = await screen.findByRole("option", { name: "Acme" });
    fireEvent.keyDown(acme, { key: "Enter" });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith("/api/dashboard/pipeline?campaignId=c1"),
    );
    // One deal picked: the per-deal block hides.
    await waitFor(() => expect(screen.queryByTestId("pipeline-deal-row")).toBeNull());
  });

  it("a pill switches the list", async () => {
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    fireEvent.click(await screen.findByTestId("pipeline-pill-POSTED"));
    expect(screen.getByTestId("pipeline-pill-POSTED")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("pipeline-pill-NOT_STARTED")).toHaveAttribute("aria-pressed", "false");
    expect(listTitles()).toEqual(["/posts/v4"]);
  });

  it("a deal row click filters to that deal", async () => {
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    fireEvent.click((await screen.findAllByTestId("pipeline-deal-row"))[0]);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith("/api/dashboard/pipeline?campaignId=c1"),
    );
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Videos by status UGC deal filter" })).toHaveTextContent("Acme"),
    );
  });

  it("the No deal row filters to campaignless videos, and the picker names it", async () => {
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    const rows = await screen.findAllByTestId("pipeline-deal-row");
    fireEvent.click(rows[1]);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith("/api/dashboard/pipeline?campaignId=none"),
    );
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Videos by status UGC deal filter" })).toHaveTextContent("No deal"),
    );
  });

  it("offers No deal in the picker only when campaignless videos exist", async () => {
    fetchMock.mockImplementation(async () => ok(acmeOnly()));
    const { unmount } = render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    await screen.findByTestId("pipeline-pill-NOT_STARTED");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Videos by status UGC deal filter" }), { key: "Enter" });
    expect(await screen.findByRole("option", { name: "Acme" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "No deal" })).toBeInTheDocument(); // acmeOnly keeps the null row
    unmount();
    fetchMock.mockImplementation(async () => ok({ ...acmeOnly(), campaigns: acmeOnly().campaigns.filter((row) => row.campaignId) }));
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    await screen.findByTestId("pipeline-pill-NOT_STARTED");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Videos by status UGC deal filter" }), { key: "Enter" });
    expect(await screen.findByRole("option", { name: "Acme" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "No deal" })).toBeNull();
  });

  it("a deal change clears the old figures; a failed load shows the error, never them", async () => {
    let fail!: () => void;
    fetchMock.mockImplementation(async (url: string) => {
      if (!url.includes("campaignId=c1")) return ok(allDeals());
      await new Promise<void>((resolve) => { fail = resolve; });
      return { ok: false, status: 500, json: async () => ({}) };
    });
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    fireEvent.click((await screen.findAllByTestId("pipeline-deal-row"))[0]);
    // Loading the new deal: the skeleton, not the all-deals figures.
    expect(await screen.findByLabelText("Loading videos by status")).toBeInTheDocument();
    expect(screen.queryByTestId("pipeline-pill-NOT_STARTED")).toBeNull();
    expect(screen.queryByText(/4 total/)).toBeNull();
    fail();
    expect(await screen.findByText("Couldn't load your videos.")).toBeInTheDocument();
    expect(screen.queryByTestId("pipeline-pill-NOT_STARTED")).toBeNull();
    expect(screen.queryByText(/4 total/)).toBeNull();
  });

  it("ignores an older response that lands after a newer one", async () => {
    let releaseAcme!: () => void;
    const noDeal: CreatorPipelineResponse = {
      ...allDeals(),
      counts: { ...emptyPipelineCounts(), POSTED: 1 },
      total: 1,
      videos: allDeals().videos.filter((v) => v.campaignId === null),
    };
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("campaignId=c1")) {
        await new Promise<void>((resolve) => { releaseAcme = resolve; });
        return ok(acmeOnly());
      }
      return ok(url.includes("campaignId=none") ? noDeal : allDeals());
    });
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    fireEvent.click((await screen.findAllByTestId("pipeline-deal-row"))[0]); // Acme: held
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith("/api/dashboard/pipeline?campaignId=c1"));
    const trigger = screen.getByRole("combobox", { name: "Videos by status UGC deal filter" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "No deal" }), { key: "Enter" });
    expect(await screen.findByText("Your planner videos by status · 1 total")).toBeInTheDocument();
    releaseAcme();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText("Your planner videos by status · 1 total")).toBeInTheDocument();
    expect(screen.queryByText(/3 total/)).toBeNull();
    expect(screen.getByTestId("pipeline-pill-POSTED")).toHaveTextContent("Posted1");
  });

  it("names a truncated phase's full count under its list", async () => {
    const many = Array.from({ length: 50 }, (_, i) => video(`e${i}`, "ERROR", "c1", "Acme"));
    fetchMock.mockImplementation(async () => ok({
      ...allDeals(),
      counts: { ...emptyPipelineCounts(), ERROR: 147 },
      total: 147,
      videos: many,
      truncatedPhases: ["ERROR"],
    }));
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    expect(await screen.findByText("Showing the newest 50 of 147.")).toBeInTheDocument();
  });

  it("shows one quiet line when there are no videos", async () => {
    fetchMock.mockImplementation(async () =>
      ok({ counts: emptyPipelineCounts(), total: 0, campaigns: [], videos: [], truncatedPhases: [] }),
    );
    render(<PipelineStatusSection campaignOptions={[]} />);
    expect(await screen.findByText("Videos land here once your planner has some.")).toBeInTheDocument();
    expect(screen.queryByTestId("pipeline-pill-NOT_STARTED")).toBeNull();
  });

  it("a malformed body is the error state, not a crash", async () => {
    fetchMock.mockImplementation(async () => ok({ posts: [] }));
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    expect(await screen.findByText("Couldn't load your videos.")).toBeInTheDocument();
  });

  it.each([
    ["a campaign row without counts", (b: CreatorPipelineResponse) => ({ ...b, campaigns: [{ ...b.campaigns[0], counts: undefined }] })],
    ["a missing phase key", (b: CreatorPipelineResponse) => ({ ...b, counts: { ...b.counts, ERROR: undefined } })],
    ["a non-finite count", (b: CreatorPipelineResponse) => ({ ...b, counts: { ...b.counts, FILMING: "1" } })],
    ["a non-numeric total", (b: CreatorPipelineResponse) => ({ ...b, total: "4" })],
    ["a missing truncatedPhases", (b: CreatorPipelineResponse) => ({ ...b, truncatedPhases: undefined })],
    ["non-array videos", (b: CreatorPipelineResponse) => ({ ...b, videos: {} })],
  ])("%s is the error state", async (_label, mangle) => {
    fetchMock.mockImplementation(async () => ok(mangle(allDeals())));
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    expect(await screen.findByText("Couldn't load your videos.")).toBeInTheDocument();
  });

  it("shows an error with Retry, and Retry refetches", async () => {
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    expect(await screen.findByText("Couldn't load your videos.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("pipeline-pill-NOT_STARTED")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
