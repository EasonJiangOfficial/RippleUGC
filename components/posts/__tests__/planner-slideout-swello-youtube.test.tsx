// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const f = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "synthetic-user" } }, status: "authenticated" }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => f.toast }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));
import { PlannerSlideout, parsePlannerYouTubeDraft } from "../PlannerSlideout";
const account = { id: "mapped", platform: "YOUTUBE", username: "synthetic", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "PARTNER", swelloYouTubeDefaultsAvailable: true };
const props = { open: true, onClose: vi.fn(), campaignId: "campaign", campaignName: "Synthetic", campaignColor: "#123456", campaignAccounts: [account], campaigns: [{ id: "campaign", name: "Synthetic", color: "#123456", fulfilment: "BOOSTED" as const, connectedAccounts: [account] }], prefillDate: "2026-10-01", onPostCreated: vi.fn() };
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); vi.stubGlobal("EventSource", class { close() {} }); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("shows the safe YouTube audience default and restores title plus choice from draft", async () => {
  const view = render(<PlannerSlideout {...props} />);
  const consent = await screen.findByRole("checkbox", { name: "Not made for kids" });
  expect(consent).toBeChecked();
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), { target: { value: "Synthetic title" } });
  await waitFor(() => expect(Object.values(localStorage).some(value => value.includes("SWELLO_ACCOUNT_DEFAULTS"))).toBe(true), { timeout: 2000 });
  view.unmount(); render(<PlannerSlideout {...props} />);
  expect(await screen.findByRole("checkbox", { name: "Not made for kids" })).toBeChecked(); expect(screen.getByRole("textbox", { name: /Title/ })).toHaveValue("Synthetic title");
});
it("does not infer consent from native false or malformed draft entries", () => {
  const native = { title: "Native", privacy: "public", categoryId: "24", madeForKids: false };
  expect(parsePlannerYouTubeDraft(JSON.stringify({ native, yes: { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "Saved", madeForKids: false }, malformed: { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "Saved", madeForKids: false, categoryId: "22" }, kids: { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "Kids", madeForKids: true }, follows: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } }))).toEqual({ native: { native, yes: { ...native, title: "Saved" } }, swello: { yes: true, follows: true } });
});
it.each([true, false, null])("hydrates held consent only from true (%s), preserves title/consent after refused PATCH", async marker => {
  const post = { id: "post", status: "PENDING_APPROVAL", creatorRequireApproval: true, approvalReady: true, publishTransport: null, premiumRail: true, description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "target", status: "PENDING_APPROVAL", swelloUseAccountDefaults: marker, youtubeTitle: "Saved title", connectedAccount: account, metrics: null }], totalViews: 0, logs: [] };
  const request = vi.fn(async (url: string, options?: RequestInit) => ({ ok: url === "/api/posts/post" && options?.method !== "PATCH", json: async () => options?.method === "PATCH" ? { error: "Synthetic refusal" } : url === "/api/posts/post" ? post : {} })); vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...props} existingPostId="post" />);
  fireEvent.click(await screen.findByTestId("youtube-settings-edit"));
  const consent = screen.getByRole("checkbox", { name: "Not made for kids" }); expect(consent).toHaveAttribute("aria-checked", String(marker === true));
  expect(screen.getByRole("textbox", { name: /Title/ })).toHaveValue("Saved title");
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), { target: { value: "Updated title" } });
  if (marker !== true) fireEvent.click(consent);
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(f.toast.error).toHaveBeenCalledWith("Synthetic refusal"));
  expect(consent).toBeChecked(); expect(screen.getByRole("textbox", { name: /Title/ })).toHaveValue("Updated title");
  expect(request.mock.calls.find(([, options]) => options?.method === "PATCH")?.[1]?.body).toBe(JSON.stringify({ youtubeSettings: { mapped: { mode: "SWELLO_ACCOUNT_DEFAULTS", title: "Updated title", madeForKids: false } } }));
});
it.each(["capability", "rail"])("preserves blocked intent on %s loss", async loss => {
  const post = { id: "post", status: "PENDING_APPROVAL", creatorRequireApproval: true, approvalReady: true, publishTransport: null, premiumRail: loss !== "rail", description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "target", status: "PENDING_APPROVAL", swelloUseAccountDefaults: true, youtubeTitle: "Saved title", connectedAccount: account, metrics: null }], totalViews: 0, logs: [] };
  const request = vi.fn(async (url: string, _options?: RequestInit) => ({ ok: url === "/api/posts/post", json: async () => url === "/api/posts/post" ? post : {} })); vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...props} campaigns={[{ ...props.campaigns[0], connectedAccounts: [{ ...account, swelloYouTubeDefaultsAvailable: loss !== "capability" }] }]} existingPostId="post" />);
  fireEvent.click(await screen.findByTestId("youtube-settings-edit"));
  expect(screen.getByRole("checkbox", { name: "Not made for kids" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  expect(f.toast.error).toHaveBeenCalledWith("Boosted YouTube settings are unavailable for this account. Refresh or choose an eligible account.");
  expect(request.mock.calls.some(([, options]) => options?.method === "PATCH")).toBe(false);
});
