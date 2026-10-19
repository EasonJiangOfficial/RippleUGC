// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const f = vi.hoisted(() => ({ metered: false, toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/components/credits/use-credit-balance", async importOriginal => ({ ...await importOriginal<typeof import("@/components/credits/use-credit-balance")>(), useCreditBalance: () => ({ balance: { metered: f.metered, postCostCredits: 0.5 } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "synthetic-user" } }, status: "authenticated" }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => f.toast }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));
import { PlannerSlideout } from "../PlannerSlideout";
import { SNAPCHAT_WARNING } from "../snapchat-warning";

const ig = { id: "ig", platform: "INSTAGRAM", username: "kentinvests", boostedFacebookCrosspost: true as boolean | null, tokenExpiresAt: null, provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true, swelloTrialReelAvailable: true };
const snap = { id: "sc", platform: "SNAPCHAT", username: "kenthustles", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "PARTNER" };
const FUTURE_DAY = (() => {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();
const propsFor = (accounts: Array<typeof ig | typeof snap>) => ({ open: true, onClose: vi.fn(), campaignId: "campaign", campaignName: "Kent", campaignColor: "#123456", campaignAccounts: accounts, campaigns: [{ id: "campaign", name: "Kent", color: "#123456", fulfilment: "BOOSTED" as const, connectedAccounts: accounts }], prefillDate: FUTURE_DAY, onPostCreated: vi.fn() });
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); vi.stubGlobal("EventSource", class { close() {} }); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))); });
afterEach(() => { f.metered = false; cleanup(); vi.unstubAllGlobals(); });
const trial = () => screen.queryByRole("switch", { name: "Boosted trial reel" });
const postBody = (request: ReturnType<typeof vi.fn>) => JSON.parse(String(request.mock.calls.find(([url, options]) => url === "/api/posts" && (options as RequestInit | undefined)?.method === "POST")?.[1]?.body));

it("creates a trial reel with the explicit Facebook value the card shows", async () => {
  const request = vi.fn(async (url: string, options?: RequestInit) => ({ ok: url === "/api/videos/from-drive", json: async () => url === "/api/videos/from-drive" ? { videoId: "synthetic-video" } : options?.method === "POST" ? { error: "Synthetic refusal" } : {} }));
  vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...propsFor([ig])} />);
  fireEvent.click(await screen.findByRole("button", { name: "Drive" }));
  fireEvent.change(screen.getByPlaceholderText("https://drive.google.com/file/d/..."), { target: { value: "https://drive.google.com/file/d/synthetic" } });
  fireEvent.click(trial()!);
  expect(screen.getByText(/Also shared to your linked Facebook page\./)).toBeInTheDocument();
  expect(screen.queryByRole("switch", { name: "Post as a Trial Reel" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Schedule Post" }));
  await waitFor(() => expect(request.mock.calls.some(([url, options]) => url === "/api/posts" && options?.method === "POST")).toBe(true));
  expect(postBody(request).instagramSettings).toEqual({ ig: { mode: "SWELLO", facebookCrosspost: true, trialReel: true } });
});

it("offers no trial reel for an ineligible account", async () => {
  render(<PlannerSlideout {...propsFor([{ ...ig, swelloTrialReelAvailable: false }])} />);
  await screen.findByRole("switch", { name: "Also post to Facebook" });
  expect(trial()).toBeNull();
});

it("never preselects Snapchat and leaves it out of the price", async () => {
  f.metered = true;
  render(<PlannerSlideout {...propsFor([{ ...ig, boostedFacebookCrosspost: false }, snap])} />);
  await screen.findByRole("switch", { name: "Also post to Facebook" });
  const snapButton = screen.getByRole("checkbox", { name: /kenthustles/ });
  expect(snapButton).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: /kentinvests/ })).toBeChecked();
  expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("0.5");
  expect(screen.getByTestId("account-free-badge-sc")).toHaveTextContent("Free");
  expect(screen.queryByTestId("planner-snapchat-warning")).toBeNull();
  fireEvent.click(snapButton);
  expect(snapButton).toBeChecked();
  expect(screen.getByTestId("planner-snapchat-warning")).toHaveTextContent(SNAPCHAT_WARNING);
  expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("0.5");
});

it("shows a sent post's trial reel read-only", async () => {
  const post = { id: "post", status: "SCHEDULED", publishTransport: "SWELLO", premiumRail: true, description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Kent", color: "#123456" }, targets: [{ id: "target", status: "SCHEDULED", igFacebookCrosspost: true, swelloTrialReel: true, connectedAccount: ig, metrics: null }], totalViews: 0, logs: [] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: url === "/api/posts/post", json: async () => url === "/api/posts/post" ? post : {} })));
  render(<PlannerSlideout {...propsFor([ig])} existingPostId="post" />);
  expect(await screen.findByText(/Boosted posting · trial reel · Facebook on/)).toBeInTheDocument();
  fireEvent.click(screen.getByTestId("instagram-settings-edit"));
  expect(trial()).toBeDisabled();
  expect(trial()).toHaveAttribute("aria-checked", "true");
  // F5: the whole card is frozen, not only the trial reel.
  expect(screen.getByRole("switch", { name: "Also post to Facebook" })).toBeDisabled();
  expect(screen.getByTestId("instagram-settings-save")).toBeDisabled();
});

it("a SWELLO_PENDING post was never sent: its Instagram settings stay editable", async () => {
  stubExisting(existing([igTarget({ swelloTrialReel: true })], { publishTransport: "SWELLO_PENDING" }));
  render(<PlannerSlideout {...propsFor([ig])} existingPostId="post" />);
  fireEvent.click(await screen.findByTestId("instagram-settings-edit"));
  await waitFor(() => expect(trial()).toBeEnabled());
  expect(screen.getByTestId("instagram-settings-save")).toBeEnabled();
});

const existing = (targets: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({ id: "post", status: "SCHEDULED", publishTransport: null, premiumRail: true, description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Kent", color: "#123456" }, targets, totalViews: 0, logs: [], ...extra });
const igTarget = (extra: Record<string, unknown> = {}) => ({ id: "t-ig", status: "SCHEDULED", igFacebookCrosspost: true, swelloTrialReel: null, connectedAccount: ig, metrics: null, ...extra });
const scTarget = { id: "t-sc", status: "SCHEDULED", igFacebookCrosspost: null, swelloTrialReel: null, connectedAccount: snap, metrics: null };
function stubExisting(post: ReturnType<typeof existing>) {
  const request = vi.fn(async (url: string, options?: RequestInit) => ({ ok: url === "/api/posts/post", json: async () => url === "/api/posts/post" && (options?.method ?? "GET") === "GET" ? post : {} }));
  vi.stubGlobal("fetch", request);
  return request;
}
const patchBody = (request: ReturnType<typeof vi.fn>) => JSON.parse(String(request.mock.calls.find(([url, options]) => url === "/api/posts/post" && (options as RequestInit | undefined)?.method === "PATCH")?.[1]?.body));

it("edit: turning a trial reel on saves it with the explicit Facebook value shown", async () => {
  const request = stubExisting(existing([igTarget()]));
  render(<PlannerSlideout {...propsFor([ig])} existingPostId="post" />);
  fireEvent.click(await screen.findByTestId("instagram-settings-edit"));
  await waitFor(() => expect(trial()).toHaveAttribute("aria-checked", "false"));
  fireEvent.click(trial()!);
  fireEvent.click(screen.getByTestId("instagram-settings-save"));
  await waitFor(() => expect(request.mock.calls.some(([url, options]) => url === "/api/posts/post" && options?.method === "PATCH")).toBe(true));
  expect(patchBody(request).instagramSettings).toEqual({ ig: { mode: "SWELLO", facebookCrosspost: true, trialReel: true } });
});

it("edit: turning a saved trial reel off sends a standard Boosted Reel, never the trial key", async () => {
  const request = stubExisting(existing([igTarget({ swelloTrialReel: true, igFacebookCrosspost: false })]));
  render(<PlannerSlideout {...propsFor([ig])} existingPostId="post" />);
  fireEvent.click(await screen.findByTestId("instagram-settings-edit"));
  await waitFor(() => expect(trial()).toHaveAttribute("aria-checked", "true"));
  fireEvent.click(trial()!);
  fireEvent.click(screen.getByTestId("instagram-settings-save"));
  await waitFor(() => expect(request.mock.calls.some(([url, options]) => url === "/api/posts/post" && options?.method === "PATCH")).toBe(true));
  expect(patchBody(request).instagramSettings).toEqual({ ig: { mode: "SWELLO", facebookCrosspost: false } });
});

it("an existing held post prices Instagram only, never its Snapchat target", async () => {
  f.metered = true;
  stubExisting(existing([igTarget({ igFacebookCrosspost: false }), scTarget], { status: "PENDING_APPROVAL", creatorRequireApproval: true, approvalReady: true }));
  render(<PlannerSlideout {...propsFor([ig, snap])} existingPostId="post" />);
  expect(await screen.findByTestId("self-approve-cost-label")).toHaveTextContent("0.5 credits");
  expect(screen.getByText(/Approving spends 0\.5 credits/)).toBeInTheDocument();
});

it("an existing held Snapchat-only post is free to approve", async () => {
  f.metered = true;
  stubExisting(existing([scTarget], { status: "PENDING_APPROVAL", creatorRequireApproval: true, approvalReady: true }));
  render(<PlannerSlideout {...propsFor([snap])} existingPostId="post" />);
  expect(await screen.findByTestId("self-approve-cost-label")).toHaveTextContent("Free");
  expect(screen.getByText("Approving spends no credits: Snapchat posting is free.")).toBeInTheDocument();
});

it("N5: a Snapchat-only create shows the free note, not a one-platform price", async () => {
  f.metered = true;
  render(<PlannerSlideout {...propsFor([snap])} />);
  const snapButton = await screen.findByRole("checkbox", { name: /kenthustles/ });
  fireEvent.click(snapButton);
  expect(snapButton).toBeChecked();
  expect(screen.getByTestId("schedule-post-cost")).toHaveTextContent("Snapchat posting is free, so this post costs no credits.");
  expect(screen.getByTestId("schedule-post-cost")).not.toHaveTextContent("0.5");
});
