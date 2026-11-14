// @vitest-environment jsdom
/**
 * "Videos by status" on /dashboard (owner 2026-11-14). Fetch is mocked; pins
 * counts, the deal picker refetch, pill → list, deal row → filter, and the
 * empty and error states.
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
    videosTruncated: false,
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
    // "No deal" renders but is not clickable.
    expect(screen.getAllByTestId("pipeline-deal-row")).toHaveLength(1);
    expect(screen.getByTestId("pipeline-deal-row-static")).toHaveTextContent("No deal");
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
    fireEvent.click(await screen.findByTestId("pipeline-deal-row"));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith("/api/dashboard/pipeline?campaignId=c1"),
    );
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Videos by status UGC deal filter" })).toHaveTextContent("Acme"),
    );
  });

  it("shows one quiet line when there are no videos", async () => {
    fetchMock.mockImplementation(async () =>
      ok({ counts: emptyPipelineCounts(), total: 0, campaigns: [], videos: [], videosTruncated: false }),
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

  it("shows an error with Retry, and Retry refetches", async () => {
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    render(<PipelineStatusSection campaignOptions={OPTIONS} />);
    expect(await screen.findByText("Couldn't load your videos.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("pipeline-pill-NOT_STARTED")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
