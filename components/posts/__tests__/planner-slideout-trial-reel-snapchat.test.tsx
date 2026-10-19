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
});
