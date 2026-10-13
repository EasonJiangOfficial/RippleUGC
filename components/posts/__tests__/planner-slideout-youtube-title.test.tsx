// @vitest-environment jsdom
/**
 * Boosted YouTube title follows the caption in the planner slideout.
 *
 * Owner: "For the YouTube title for the boosted posting thing, make sure
 * everywhere that it syncs with the caption". The slideout used to send
 * title "" (refused by the server) and the consent checkbox froze the title
 * at the caption it saw on that click.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const f = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "synthetic-user" } }, status: "authenticated" }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => f.toast }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));
import { PlannerSlideout } from "../PlannerSlideout";
import { youtubeCreateSettingsSchema } from "@/lib/swello/youtube-settings";

const account = { id: "mapped", platform: "YOUTUBE", username: "synthetic", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "PARTNER", swelloYouTubeDefaultsAvailable: true };
const FUTURE_DAY = (() => {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();
const props = { open: true, onClose: vi.fn(), campaignId: "campaign", campaignName: "Synthetic", campaignColor: "#123456", campaignAccounts: [account], campaigns: [{ id: "campaign", name: "Synthetic", color: "#123456", fulfilment: "BOOSTED" as const, connectedAccounts: [account] }], prefillDate: FUTURE_DAY, onPostCreated: vi.fn() };
const post = (over: Record<string, unknown>) => ({ id: "post", status: "SCHEDULED", publishTransport: null, premiumRail: true, description: "", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [], totalViews: 0, logs: [], ...over });
const title = () => screen.getByRole("textbox", { name: /^Title/ });
const caption = () => screen.getByPlaceholderText("Write an engaging caption...");
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); vi.stubGlobal("EventSource", class { close() {} }); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows the caption as the title and sends an entry the server schema accepts", async () => {
  const request = vi.fn(async (url: string, options?: RequestInit) => ({ ok: url === "/api/videos/from-drive", json: async () => url === "/api/videos/from-drive" ? { videoId: "synthetic-video" } : options?.method === "POST" ? { error: "Synthetic refusal" } : {} }));
  vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...props} />);
  expect(await screen.findByRole("checkbox", { name: "Not made for kids" })).toBeChecked();
  fireEvent.change(caption(), { target: { value: "Hello world caption" } });
  expect(title()).toHaveValue("Hello world caption");
  fireEvent.click(screen.getByRole("button", { name: "Drive" }));
  fireEvent.change(screen.getByPlaceholderText("https://drive.google.com/file/d/..."), { target: { value: "https://drive.google.com/file/d/synthetic" } });
  fireEvent.click(screen.getByRole("button", { name: "Schedule Post" }));
  await waitFor(() => expect(request.mock.calls.some(([url, options]) => url === "/api/posts" && options?.method === "POST")).toBe(true));
  const entry = JSON.parse(String(request.mock.calls.find(([url, options]) => url === "/api/posts" && options?.method === "POST")?.[1]?.body)).youtubeSettings.mapped;
  expect(entry).toEqual({ mode: "SWELLO_ACCOUNT_DEFAULTS", title: "Hello world caption", madeForKids: false });
  expect(youtubeCreateSettingsSchema.safeParse(entry).success).toBe(true);
  expect(f.toast.error).not.toHaveBeenCalledWith(expect.stringMatching(/YouTube title|not made for kids/));
});

it("keeps following the caption after the consent checkbox is toggled", async () => {
  render(<PlannerSlideout {...props} />);
  const consent = await screen.findByRole("checkbox", { name: "Not made for kids" });
  fireEvent.change(caption(), { target: { value: "First caption" } });
  fireEvent.click(consent); fireEvent.click(consent);
  expect(consent).toBeChecked();
  fireEvent.change(caption(), { target: { value: "Second caption" } });
  expect(title()).toHaveValue("Second caption");
  // A typed title is the creator's own and stops following.
  fireEvent.change(title(), { target: { value: "My own title" } });
  fireEvent.change(caption(), { target: { value: "Third caption" } });
  expect(title()).toHaveValue("My own title");
});

it("falls back to the video filename on a blank draft with an empty caption", async () => {
  const draft = post({ video: { id: "video", filename: "clip-3.mp4", sizeBytes: "1", mimeType: "video/mp4" } });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ ok: url === "/api/posts/post", json: async () => url === "/api/posts/post" ? draft : {} })));
  render(<PlannerSlideout {...props} existingPostId="post" />);
  await screen.findByRole("checkbox", { name: "Not made for kids" });
  await waitFor(() => expect(title()).toHaveValue("clip-3"));
});

it("shows a NULL stored title as the caption, marked '· from caption', and seeds Edit with it", async () => {
  const existing = post({ description: "Hello world caption", targets: [{ id: "target", status: "SCHEDULED", swelloUseAccountDefaults: true, youtubeTitle: null, connectedAccount: account, metrics: null }] });
  const request = vi.fn(async (url: string, options?: RequestInit) => ({ ok: url === "/api/posts/post" && options?.method !== "PATCH", json: async () => options?.method === "PATCH" ? { error: "Synthetic refusal" } : url === "/api/posts/post" ? existing : {} }));
  vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...props} existingPostId="post" />);
  expect(await screen.findByText(/Hello world caption · from caption/)).toBeInTheDocument();
  fireEvent.click(screen.getByTestId("youtube-settings-edit"));
  expect(title()).toHaveValue("Hello world caption");
  // An empty title is allowed: it follows the caption and is not sent.
  fireEvent.change(title(), { target: { value: "  " } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(f.toast.error).toHaveBeenCalledWith("Synthetic refusal"));
  expect(request.mock.calls.find(([, options]) => options?.method === "PATCH")?.[1]?.body).toBe(JSON.stringify({ youtubeSettings: { mapped: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } } }));
});
