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
import { PlannerSlideout, parsePlannerInstagramDraft } from "../PlannerSlideout";
// UGC deal Facebook OFF unless a test says otherwise; dealOn is the owner's case.
const account = { id: "mapped", platform: "INSTAGRAM", username: "synthetic", boostedFacebookCrosspost: null as boolean | null, tokenExpiresAt: null, provider: "PARTNER", swelloInstagramAvailable: true, swelloFacebookCrosspostAvailable: true };
// ⚠️ RELATIVE, never a literal day: the slideout refuses to schedule into the
// past, so the fixed "2026-10-01" turned both create-post cases into 5s
// timeouts on 2026-10-02 with no code change. A week ahead, local calendar day.
const FUTURE_DAY = (() => {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();
const props = { open: true, onClose: vi.fn(), campaignId: "campaign", campaignName: "Synthetic", campaignColor: "#123456", campaignAccounts: [account], campaigns: [{ id: "campaign", name: "Synthetic", color: "#123456", fulfilment: "BOOSTED" as const, connectedAccounts: [account] }], prefillDate: FUTURE_DAY, onPostCreated: vi.fn() };
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); vi.stubGlobal("EventSource", class { close() {} }); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))); });
afterEach(() => { f.metered = false; cleanup(); vi.unstubAllGlobals(); });
// A switch, never a checkbox (owner: "make it a toggle").
const fb = () => screen.getByRole("switch", { name: "Also post to Facebook" });
const findFb = () => screen.findByRole("switch", { name: "Also post to Facebook" });
const dealOn = { ...account, boostedFacebookCrosspost: true };
const dealOnProps = { ...props, campaignAccounts: [dealOn], campaigns: [{ ...props.campaigns[0], connectedAccounts: [dealOn] }] };
const postBody = (request: ReturnType<typeof vi.fn>) => JSON.parse(String(request.mock.calls.find(([url, options]) => url === "/api/posts" && (options as RequestInit | undefined)?.method === "POST")?.[1]?.body));
const noReelBox = () => expect(screen.queryByRole("checkbox", { name: "Standard Instagram Reel" })).toBeNull();
it("quotes the Facebook half-credit on both existing schedule cost surfaces", async () => {
  f.metered = true;
  render(<PlannerSlideout {...props} />);
  expect(await findFb()).not.toBeChecked(); noReelBox();
  expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("0.5");
  fireEvent.click(fb());
  expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("1 credit");
  expect(screen.getByTestId("schedule-post-cost")).toHaveTextContent("1 credit");
  fireEvent.click(fb());
  expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("0.5");
});
it("quotes the saved Facebook default until the creator turns Facebook off", async () => {
  f.metered = true;
  const defaultOn = { ...account, boostedFacebookCrosspost: true };
  render(<PlannerSlideout {...props} campaignAccounts={[defaultOn]} campaigns={[{ ...props.campaigns[0], connectedAccounts: [defaultOn] }]} />);
  expect(await findFb()).toBeChecked(); noReelBox();
  expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("1 credit");
  fireEvent.click(fb());
  expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("0.5");
  fireEvent.click(screen.getByTestId("post-rail-toggle-NORMAL"));
  expect(screen.queryByTestId("schedule-post-cost-label")).toBeNull();
});
it("follows the deal (OFF) untouched, persists only a real choice and keeps Boosted Trial Reels hidden", async () => {
  const view = render(<PlannerSlideout {...props} />);
  expect(await findFb()).not.toBeChecked(); noReelBox();
  expect(screen.queryByRole("switch", { name: "Post as a Trial Reel" })).toBeNull();
  // Untouched = follow the deal: no explicit false is ever written.
  await new Promise(resolve => setTimeout(resolve, 1200));
  expect(Object.values(localStorage).some(value => value.includes("facebookCrosspost"))).toBe(false);
  fireEvent.click(fb()); expect(fb()).toBeChecked();
  await waitFor(() => expect(Object.values(localStorage).some(value => /facebookCrosspost\\*":true/.test(value))).toBe(true), { timeout: 2000 });
  view.unmount(); render(<PlannerSlideout {...props} />);
  expect(await findFb()).toBeChecked(); noReelBox();
  fireEvent.click(fb()); expect(fb()).not.toBeChecked(); fireEvent.click(fb()); expect(fb()).toBeChecked();
  expect(screen.queryByRole("switch", { name: "Post as a Trial Reel" })).toBeNull();
});
it("keeps the safe Instagram default but clears Facebook when changing the video source", async () => {
  render(<PlannerSlideout {...props} />);
  fireEvent.click(await findFb()); expect(fb()).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Drive" }));
  await waitFor(() => expect(fb()).not.toBeChecked()); noReelBox();
});
it("clears Facebook across a rail round trip and re-applies the standard Reel default", async () => {
  render(<PlannerSlideout {...props} />);
  fireEvent.click(await findFb()); expect(fb()).toBeChecked();
  fireEvent.click(screen.getByTestId("post-rail-toggle-NORMAL"));
  expect(screen.queryByRole("switch", { name: "Also post to Facebook" })).toBeNull();
  fireEvent.click(screen.getByTestId("post-rail-toggle-BOOSTED"));
  await waitFor(() => expect(fb()).not.toBeChecked()); noReelBox();
});
it("discards restored Swello intent", async () => {
  const view = render(<PlannerSlideout {...props} />);
  fireEvent.click(await findFb());
  await waitFor(() => expect(Object.values(localStorage).some(value => /facebookCrosspost\\*":true/.test(value))).toBe(true));
  view.unmount();
  const key = Object.keys(localStorage).find(key => key.startsWith("ripple:planner-draft:"))!;
  const draft = JSON.parse(localStorage.getItem(key)!);
  localStorage.setItem(key, JSON.stringify({ ...draft, updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() }));
  render(<PlannerSlideout {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
  await waitFor(() => expect(fb()).not.toBeChecked()); noReelBox();
});
it("restores only valid explicit choices without inferring consent from native settings", () => {
  const native = { trialReel: true, trialReelType: "manual" };
  expect(parsePlannerInstagramDraft(JSON.stringify({ native, only: { version: 1, native, facebookCrosspost: false }, both: { version: 1, native, facebookCrosspost: true }, malformed: { version: 1, native, facebookCrosspost: "false" } }))).toEqual({ native: { native, only: native, both: native }, swello: { only: false, both: true } });
});
it.each([true, false])("creates a post with explicit Swello Instagram settings (%s)", async facebookCrosspost => {
  const request = vi.fn(async (url: string, options?: RequestInit) => ({ ok: url === "/api/videos/from-drive", json: async () => url === "/api/videos/from-drive" ? { videoId: "synthetic-video" } : options?.method === "POST" ? { error: "Synthetic refusal" } : {} }));
  vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Drive" }));
  fireEvent.change(screen.getByPlaceholderText("https://drive.google.com/file/d/..."), { target: { value: "https://drive.google.com/file/d/synthetic" } });
  noReelBox(); expect(fb()).not.toBeChecked();
  // Deal OFF: only turning it ON is a choice of its own. Untouched follows.
  if (facebookCrosspost) fireEvent.click(fb());
  fireEvent.click(screen.getByRole("button", { name: "Schedule Post" }));
  await waitFor(() => expect(request.mock.calls.some(([url, options]) => url === "/api/posts" && options?.method === "POST")).toBe(true));
  expect(postBody(request).instagramSettings).toEqual({ mapped: facebookCrosspost ? { mode: "SWELLO", facebookCrosspost } : { trialReel: false, trialReelType: "manual" } });
});
it.each([true, false])("sends held explicit Swello intent (%s) and retains it after a refused PATCH", async facebookCrosspost => {
  const post = { id: "post", status: "PENDING_APPROVAL", creatorRequireApproval: true, approvalReady: true, publishTransport: null, premiumRail: true, description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "target", status: "PENDING_APPROVAL", igFacebookCrosspost: facebookCrosspost, connectedAccount: account, metrics: null }], totalViews: 0, logs: [] };
  const request = vi.fn(async (url: string, options?: RequestInit) => ({ ok: url === "/api/posts/post" && options?.method !== "PATCH", json: async () => options?.method === "PATCH" ? { error: "Synthetic refusal" } : url === "/api/posts/post" ? post : {} }));
  vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...props} existingPostId="post" />);
  fireEvent.click(await screen.findByTestId("instagram-settings-edit"));
  noReelBox(); expect(fb()).toHaveAttribute("aria-checked", String(facebookCrosspost));
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(f.toast.error).toHaveBeenCalledWith("Synthetic refusal"));
  expect(fb()).toHaveAttribute("aria-checked", String(facebookCrosspost));
  expect(request.mock.calls.find(([, options]) => options?.method === "PATCH")?.[1]?.body).toBe(JSON.stringify({ instagramSettings: { mapped: { mode: "SWELLO", facebookCrosspost } } }));
});
it("shows exact-linked Facebook analytics as a separate published account card", async () => {
  const post = { id: "post", status: "PUBLISHED", publishTransport: "SWELLO", premiumRail: true, description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "target", status: "PUBLISHED", igFacebookCrosspost: true, connectedAccount: account, metrics: { viewCount: 120, likeCount: 4, commentCount: 1, permalinkUrl: "https://instagram.com/reel/ig/" }, facebookAnalytics: { viewCount: 80, likeCount: 3, commentCount: 1, permalinkUrl: "https://facebook.com/reel/fb/" } }], totalViews: 200, logs: [] };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => post })));
  render(<PlannerSlideout {...props} existingPostId="post" />);
  expect(await screen.findByRole("link", { name: /Facebook/ })).toHaveAttribute("href", "https://facebook.com/reel/fb/");
  expect(screen.getByText("80 views · 3 likes")).toBeInTheDocument();
  expect(screen.getByText("Published")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancel post" })).toBeNull();
});
it("keeps Facebook's shared platform time visible after analytics arrive", async () => {
  const remoteScheduledFor = "2077-10-01T12:05:00Z";
  const post = { id: "post", status: "PUBLISHED", publishTransport: "SWELLO", premiumRail: true, description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "target", status: "PUBLISHED", igFacebookCrosspost: true, remoteScheduledFor, connectedAccount: account, metrics: null, facebookAnalytics: { viewCount: 80, likeCount: 3, commentCount: 1, permalinkUrl: "https://facebook.com/reel/fb/" } }], totalViews: 80, logs: [] };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => post })));
  const view = render(<PlannerSlideout {...props} existingPostId="post" />);
  const facebookLink = await screen.findByRole("link", { name: /Facebook/ });
  const facebookCard = facebookLink.parentElement!.parentElement!;
  expect(facebookCard.querySelector("time")).toHaveAttribute("datetime", remoteScheduledFor);
  const times = view.baseElement.querySelectorAll(`time[datetime="${remoteScheduledFor}"]`);
  expect(times).toHaveLength(2);
  expect(times[0].textContent).toBe(times[1].textContent);
});
it("never calls an unverified or failed Facebook cross-post published", async () => {
  const post = { id: "post", status: "FAILED", publishTransport: "SWELLO", premiumRail: true, description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "target", status: "FAILED", igFacebookCrosspost: true, remoteScheduledFor: "2077-10-01T12:05:00Z", connectedAccount: account, metrics: null, facebookAnalytics: null }], totalViews: 0, logs: [] };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => post })));
  render(<PlannerSlideout {...props} existingPostId="post" />);
  expect(await screen.findByText("Scheduling failed")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Facebook/ })).toBeNull();
});
it.each([["PARTIAL", "SCHEDULED"], ["PARTIAL", "CANCELLED"], ["PUBLISHED", "SCHEDULED"], ["CANCELLED", "SCHEDULED"], ["FAILED", "FAILED"]])("uses target cancellation state over parent %s (%s)", async (parentStatus, status) => {
  const post = { id: "post", status: parentStatus, publishTransport: "SWELLO", premiumRail: true, description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "posted", status: "PUBLISHED", connectedAccount: account, metrics: null }, { id: "remaining", status, connectedAccount: { ...account, id: "other" }, metrics: null }], totalViews: 0, logs: [] };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => post })));
  render(<PlannerSlideout {...props} existingPostId="post" />);
  await screen.findAllByText("Synthetic");
  if (status !== "CANCELLED") expect(screen.getByRole("button", { name: "Cancel post" })).toBeInTheDocument();
  else expect(screen.queryByRole("button", { name: "Cancel post" })).toBeNull();
});
it.each(["capability", "facebook", "rail"])("blocks held Facebook intent on %s loss without native fallback", async loss => {
  const post = { id: "post", status: "PENDING_APPROVAL", creatorRequireApproval: true, approvalReady: true, publishTransport: null, premiumRail: loss !== "rail", description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "target", status: "PENDING_APPROVAL", igFacebookCrosspost: true, connectedAccount: account, metrics: null }], totalViews: 0, logs: [] };
  const request = vi.fn(async (url: string, _options?: RequestInit) => ({ ok: url === "/api/posts/post", json: async () => url === "/api/posts/post" ? post : {} }));
  vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...props} campaigns={[{ ...props.campaigns[0], connectedAccounts: [{ ...account, swelloInstagramAvailable: loss !== "capability", swelloFacebookCrosspostAvailable: loss !== "facebook" }] }]} existingPostId="post" />);
  fireEvent.click(await screen.findByTestId("instagram-settings-edit"));
  // Capability or rail loss hides the toggle and names the reason; Facebook
  // loss keeps it so the creator can turn it OFF (never silently stays ON).
  if (loss === "facebook") { expect(fb()).toBeChecked(); expect(fb()).toBeEnabled(); }
  else expect(screen.queryByRole("switch", { name: "Also post to Facebook" })).toBeNull();
  expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
  expect(screen.queryByRole("switch", { name: "Post as a Trial Reel" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  expect(f.toast.error).toHaveBeenCalled();
  expect(request.mock.calls.some(([, options]) => options?.method === "PATCH")).toBe(false);
  if (loss !== "facebook") return;
  // A creator's OFF always saves as an explicit false, never "follow": a later
  // Page relink or deal-ON must not re-enable (and bill) it.
  fireEvent.click(fb()); expect(fb()).not.toBeChecked(); fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(request.mock.calls.find(([, options]) => options?.method === "PATCH")?.[1]?.body).toBe(JSON.stringify({ instagramSettings: { mapped: { mode: "SWELLO", facebookCrosspost: false } } })));
});

// ─── The owner's case: the UGC deal has Facebook ON and the Page is linked ───
const draftVideoPost = (over: Record<string, unknown>) => ({ id: "post", status: "SCHEDULED", publishTransport: null, premiumRail: true, description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [], totalViews: 0, logs: [], ...over });
it("deal ON: a new post shows the switch ON and the price counts Facebook", async () => {
  f.metered = true;
  render(<PlannerSlideout {...dealOnProps} />);
  expect(await findFb()).toBeChecked(); expect(fb()).toBeEnabled();
  expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("1 credit");
  fireEvent.click(fb()); expect(fb()).not.toBeChecked();
  expect(screen.getByTestId("schedule-post-cost-label")).toHaveTextContent("0.5");
});
it.each([["untouched", false], ["toggled off", true]] as const)("deal ON: %s submit sends the right Instagram shape", async (_label, toggle) => {
  const request = vi.fn(async (url: string, options?: RequestInit) => ({ ok: url === "/api/videos/from-drive", json: async () => url === "/api/videos/from-drive" ? { videoId: "synthetic-video" } : options?.method === "POST" ? { error: "Synthetic refusal" } : {} }));
  vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...dealOnProps} />);
  fireEvent.click(await screen.findByRole("button", { name: "Drive" }));
  fireEvent.change(screen.getByPlaceholderText("https://drive.google.com/file/d/..."), { target: { value: "https://drive.google.com/file/d/synthetic" } });
  expect(fb()).toBeChecked();
  if (toggle) fireEvent.click(fb());
  fireEvent.click(screen.getByRole("button", { name: "Schedule Post" }));
  await waitFor(() => expect(request.mock.calls.some(([url, options]) => url === "/api/posts" && options?.method === "POST")).toBe(true));
  // Untouched = the native shape (stored NULL = follow the deal). Only OFF is a choice.
  expect(postBody(request).instagramSettings).toEqual({ mapped: toggle ? { mode: "SWELLO", facebookCrosspost: false } : { trialReel: false, trialReelType: "manual" } });
});
it("deal ON: a blank draft (0 targets) shows the switch ON", async () => {
  const post = draftVideoPost({});
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: url === "/api/posts/post", json: async () => url === "/api/posts/post" ? post : {} })));
  render(<PlannerSlideout {...dealOnProps} existingPostId="post" />);
  expect(await findFb()).toBeChecked();
  expect(screen.queryByTestId("instagram-settings-edit")).toBeNull();
});
it("deal ON: an existing NULL target reads ON from the deal, edits ON and saves the native shape", async () => {
  const post = draftVideoPost({ targets: [{ id: "target", status: "SCHEDULED", igFacebookCrosspost: null, igTrialReelType: null, connectedAccount: dealOn, metrics: null }] });
  const request = vi.fn(async (url: string, options?: RequestInit) => ({ ok: url === "/api/posts/post" && options?.method !== "PATCH", json: async () => options?.method === "PATCH" ? { error: "Synthetic refusal" } : url === "/api/posts/post" ? post : {} }));
  vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...dealOnProps} existingPostId="post" />);
  expect(await screen.findByText(/Boosted posting · standard Reel · Facebook on · UGC deal setting/)).toBeInTheDocument();
  // The pre-send Facebook row follows the deal too.
  expect(screen.getByText(/Cross-posted via Instagram/)).toBeInTheDocument();
  fireEvent.click(screen.getByTestId("instagram-settings-edit"));
  expect(fb()).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(f.toast.error).toHaveBeenCalledWith("Synthetic refusal"));
  expect(request.mock.calls.find(([, options]) => options?.method === "PATCH")?.[1]?.body).toBe(JSON.stringify({ instagramSettings: { mapped: { trialReel: false, trialReelType: "manual" } } }));
  fireEvent.click(fb()); fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(request.mock.calls.filter(([, options]) => options?.method === "PATCH")[1]?.[1]?.body).toBe(JSON.stringify({ instagramSettings: { mapped: { mode: "SWELLO", facebookCrosspost: false } } })));
});
it("deal ON: an already-sent NULL target never shows a Facebook row", async () => {
  const post = draftVideoPost({ status: "PUBLISHED", publishTransport: "SWELLO", targets: [{ id: "target", status: "PUBLISHED", igFacebookCrosspost: null, connectedAccount: dealOn, metrics: null }] });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => post })));
  render(<PlannerSlideout {...dealOnProps} existingPostId="post" />);
  await screen.findAllByText("Synthetic");
  expect(screen.queryByText(/Cross-posted via Instagram/)).toBeNull();
});
// An authorized post (publishTransport "SWELLO") is never stamped again, so a
// NULL target shows what is stored even while it is still SCHEDULED.
it.each([["SWELLO", false], ["SWELLO_PENDING", true], [null, true]] as const)("deal ON: a SCHEDULED NULL target with transport %s follows the deal: %s", async (publishTransport, follows) => {
  const post = draftVideoPost({ publishTransport, targets: [{ id: "target", status: "SCHEDULED", igFacebookCrosspost: null, igTrialReelType: null, connectedAccount: dealOn, metrics: null }] });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: url === "/api/posts/post", json: async () => url === "/api/posts/post" ? post : {} })));
  render(<PlannerSlideout {...dealOnProps} existingPostId="post" />);
  expect(await screen.findByText(follows ? /standard Reel · Facebook on · UGC deal setting/ : /standard Reel · Instagram only · UGC deal setting/)).toBeInTheDocument();
  expect(screen.queryByText(/Cross-posted via Instagram/) !== null).toBe(follows);
});
