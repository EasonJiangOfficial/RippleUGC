// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
const f = vi.hoisted(() => ({ native: vi.fn(), toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }, router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => f.router }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "synthetic-user" } }, status: "authenticated" }) }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => f.toast }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));
vi.mock("@/components/posts/TikTokPostSettings", async original => ({ ...await original<typeof import("../TikTokPostSettings")>(), TikTokPostSettings: (props: { accountId: string }) => { f.native(props.accountId); return <div data-testid={`native-${props.accountId}`} />; } }));
import { PlannerSlideout, parsePlannerTikTokDraft } from "../PlannerSlideout";
const account = { id: "mapped", platform: "TIKTOK", username: "synthetic", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "PARTNER", swelloTikTokDefaultsAvailable: true };
const props = { open: true, onClose: vi.fn(), campaignId: "campaign", campaignName: "Synthetic", campaignColor: "#123456", campaignAccounts: [account], campaigns: [{ id: "campaign", name: "Synthetic", color: "#123456", fulfilment: "BOOSTED" as const, connectedAccounts: [account] }], prefillDate: "2026-10-01", onPostCreated: vi.fn() };
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); vi.stubGlobal("EventSource", class { close() {} }); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("preselects posting defaults instead of native controls for a verified boosted account", async () => {
  const view = render(<PlannerSlideout {...props} />);
  const consent = await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" });
  expect(consent).toBeChecked(); expect(f.native).not.toHaveBeenCalled();
  fireEvent.click(consent); expect(consent).not.toBeChecked();
  view.rerender(<PlannerSlideout {...props} campaigns={[{ ...props.campaigns[0], connectedAccounts: [{ ...account }] }]} />);
  expect(screen.getByRole("checkbox", { name: "Use this account’s posting defaults" })).not.toBeChecked();
});
it("does not infer verified consent from PARTNER or BOOSTED", async () => {
  const unverified = { ...account, swelloTikTokDefaultsAvailable: false };
  render(<PlannerSlideout {...props} campaignAccounts={[unverified]} campaigns={[{ ...props.campaigns[0], connectedAccounts: [unverified] }]} />);
  expect(await screen.findByTestId("native-mapped")).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeNull();
});
it("clears detached sound when capability disappears and reseeds eligible defaults", async () => {
  const view = render(<PlannerSlideout {...props} />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  fireEvent.change(screen.getByRole("textbox", { name: "TikTok music link (optional)" }), { target: { value: "https://www.tiktok.com/music/synthetic-1234567890" } });
  const unavailable = { ...account, swelloTikTokDefaultsAvailable: false };
  view.rerender(<PlannerSlideout {...props} campaigns={[{ ...props.campaigns[0], connectedAccounts: [unavailable] }]} />);
  await screen.findByTestId("native-mapped");
  view.rerender(<PlannerSlideout {...props} />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  expect(screen.getByRole("textbox", { name: "TikTok music link (optional)" })).toHaveValue("");
});
it("new composer source resets prior sound and uses fresh posting defaults", async () => {
  const view = render(<PlannerSlideout {...props} />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  fireEvent.change(screen.getByRole("textbox", { name: "TikTok music link (optional)" }), { target: { value: "https://www.tiktok.com/music/synthetic-1234567890" } });
  view.rerender(<PlannerSlideout {...props} prefillDate="2026-10-02" />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  expect(screen.getByRole("textbox", { name: "TikTok music link (optional)" })).toHaveValue("");
});
it("rail and campaign changes discard detached sound rather than submit it invisibly", async () => {
  const view = render(<PlannerSlideout {...props} />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  fireEvent.change(screen.getByRole("textbox", { name: "TikTok music link (optional)" }), { target: { value: "https://www.tiktok.com/music/synthetic-1234567890" } });
  fireEvent.click(screen.getByRole("radio", { name: /Normal/ }));
  fireEvent.click(screen.getByRole("radio", { name: /Boosted/ }));
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  expect(screen.getByRole("textbox", { name: "TikTok music link (optional)" })).toHaveValue("");
  fireEvent.change(screen.getByRole("textbox", { name: "TikTok music link (optional)" }), { target: { value: "https://www.tiktok.com/music/synthetic-1234567890" } });
  const replacement = { ...account, id: "replacement" };
  view.rerender(<PlannerSlideout {...props} campaignId="other" campaignAccounts={[replacement]} campaigns={[{ ...props.campaigns[0], id: "other", connectedAccounts: [replacement] }]} />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  expect(screen.getByRole("textbox", { name: "TikTok music link (optional)" })).toHaveValue("");
});
it("restores explicit consent from a saved local draft without native defaults", async () => {
  const first = render(<PlannerSlideout {...props} />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  fireEvent.change(screen.getByRole("textbox", { name: "TikTok music link (optional)" }), { target: { value: "https://www.tiktok.com/music/synthetic-1234567890" } });
  await waitFor(() => expect(Object.values(localStorage).some(value => value.includes("SWELLO_ACCOUNT_DEFAULTS"))).toBe(true), { timeout: 2000 });
  first.unmount();
  render(<PlannerSlideout {...props} />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  expect(screen.getByRole("textbox", { name: "TikTok music link (optional)" })).toHaveValue("https://www.tiktok.com/music/synthetic-1234567890");
  expect(f.native).not.toHaveBeenCalled();
});
it("strictly restores the union without treating native settings or malformed marker as consent", () => {
  expect(parsePlannerTikTokDraft(JSON.stringify({ soundOnly: { soundUrl: "https://www.tiktok.com/music/synthetic-1234567890" }, bad: { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: "invalid" } }))).toEqual({ native: {}, swello: {}, sound: {} });
  const native = { privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: true, allowDuet: true, allowStitch: true, disclosureEnabled: false, isBrandOrganic: false, isBrandedContent: false };
  expect(parsePlannerTikTokDraft(JSON.stringify({ native, yes: { mode: "SWELLO_ACCOUNT_DEFAULTS" }, extra: { mode: "SWELLO_ACCOUNT_DEFAULTS", allowComment: false }, no: false, empty: null }))).toEqual({ native: { native }, swello: { yes: true }, sound: {} });
  expect(parsePlannerTikTokDraft("[]")).toEqual({ native: {}, swello: {}, sound: {} });
});
it("Discard removes restored sound and returns to fresh platform defaults", async () => {
  const sound = "https://www.tiktok.com/music/synthetic-1234567890";
  const youtube = { ...account, id: "youtube", platform: "YOUTUBE", swelloYouTubeDefaultsAvailable: true };
  const mixed = { ...props, campaignAccounts: [account, youtube], campaigns: [{ ...props.campaigns[0], connectedAccounts: [account, youtube] }] };
  const first = render(<PlannerSlideout {...mixed} />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  fireEvent.change(screen.getByRole("textbox", { name: "TikTok music link (optional)" }), { target: { value: sound } });
  expect(screen.getByRole("checkbox", { name: "Not made for kids" })).toBeChecked();
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Saved title" } });
  await waitFor(() => expect(Object.values(localStorage).some(value => value.includes(sound))).toBe(true), { timeout: 2000 });
  first.unmount();
  for (const key of Object.keys(localStorage)) {
    const saved = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...saved, updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() }));
  }
  render(<PlannerSlideout {...mixed} />);
  expect(await screen.findByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  expect(screen.getByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeChecked();
  expect(screen.getByRole("textbox", { name: "TikTok music link (optional)" })).toHaveValue("");
  expect(screen.getByRole("checkbox", { name: "Not made for kids" })).toBeChecked();
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "New title" } });
  fireEvent.change(screen.getByPlaceholderText(/caption/i), { target: { value: "A new draft" } });
  await waitFor(() => expect(Object.values(localStorage).some(value => value.includes("A new draft"))).toBe(true), { timeout: 2000 });
  expect(Object.values(localStorage).some(value => value.includes(sound))).toBe(false);
});
it.each([true, false, null])("hydrates held/null-transport consent only for persisted true (%s), preserves it on refused save", async marker => {
  const post = { id: "post", status: "PENDING_APPROVAL", creatorRequireApproval: true, approvalReady: true, publishTransport: null, premiumRail: true, description: "Synthetic caption", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: { id: "video", filename: "synthetic.mp4", sizeBytes: "1024", mimeType: "video/mp4" }, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "target", status: "PENDING_APPROVAL", swelloUseAccountDefaults: marker, connectedAccount: account, metrics: null }], totalViews: 0, logs: [] };
  const request = vi.fn(async (url: string, options?: RequestInit) => url.endsWith("/self-approve") ? { ok: true, json: async () => ({}) } : url === "/api/posts/post" ? options?.method === "PATCH" ? { ok: false, json: async () => ({ error: "Synthetic refusal" }) } : { ok: true, json: async () => post } : { ok: false, json: async () => ({}) });
  const soundUrl = "https://www.tiktok.com/music/synthetic-1234567890";
  Object.assign(post.targets[0], { tiktokSoundUrl: soundUrl });
  vi.stubGlobal("fetch", request);
  render(<PlannerSlideout {...props} existingPostId="post" />);
  const settingsLabel = await screen.findByText("TikTok settings");
  if (marker === true) {
    expect(screen.getByText("Posting costs 0.5 credits. Approval alone doesn’t spend credits; they’re charged when scheduling starts.")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("self-approve-button"));
    await waitFor(() => expect(f.toast.success).toHaveBeenCalledWith("Approved. Scheduling status will update here."));
  }
  else expect(screen.getByText(/Approving spends 0.5 credits/)).toBeInTheDocument();
  fireEvent.click(within(settingsLabel.parentElement!).getByRole("button", { name: "Edit" }));
  const consent = screen.getByRole("checkbox", { name: "Use this account’s posting defaults" });
  expect(consent).toHaveAttribute("aria-checked", String(marker === true));
  const soundInput = screen.getByRole("textbox", { name: "TikTok music link (optional)" });
  expect(soundInput).toHaveValue(soundUrl);
  if (marker !== true) expect(soundInput).toBeDisabled();
  expect(f.native).not.toHaveBeenCalled();
  if (marker !== true) fireEvent.click(consent);
  fireEvent.change(soundInput, { target: { value: "invalid" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  expect(request.mock.calls.some(([, options]) => options?.method === "PATCH")).toBe(false);
  expect(screen.getByRole("alert")).toHaveTextContent("canonical HTTPS TikTok music link");
  fireEvent.change(soundInput, { target: { value: soundUrl } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(f.toast.error).toHaveBeenCalledWith("Synthetic refusal"));
  expect(consent).toBeChecked();
  expect(soundInput).toHaveValue(soundUrl);
  expect(request.mock.calls.find(([, options]) => options?.method === "PATCH")?.[1]?.body).toBe(JSON.stringify({ tiktokSettings: { mapped: { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl } } }));
  fireEvent.change(soundInput, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(request.mock.calls.filter(([, options]) => options?.method === "PATCH").at(-1)?.[1]?.body).toBe(JSON.stringify({ tiktokSettings: { mapped: { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: null } } })));
});
it.each(["capability", "rail"])("does not convert persisted consent into native settings after %s loss", async loss => {
  const post = { id: "post", status: "SCHEDULED", publishTransport: null, premiumRail: loss !== "rail", description: "Synthetic", scheduledAt: "2077-10-01T12:00:00Z", createdAt: "2026-09-01T12:00:00Z", video: null, videoUrl: null, campaign: { id: "campaign", name: "Synthetic", color: "#123456" }, targets: [{ id: "target", status: "SCHEDULED", swelloUseAccountDefaults: true, connectedAccount: account, metrics: null }], totalViews: 0, logs: [] };
  const request = vi.fn(async (url: string, _options?: RequestInit) => ({ ok: url === "/api/posts/post", json: async () => url === "/api/posts/post" ? post : {} })); vi.stubGlobal("fetch", request);
  const current = { ...account, swelloTikTokDefaultsAvailable: loss !== "capability" };
  render(<PlannerSlideout {...props} campaigns={[{ ...props.campaigns[0], connectedAccounts: [current] }]} existingPostId="post" />);
  const label = await screen.findByText("TikTok settings"); fireEvent.click(within(label.parentElement!).getByRole("button", { name: "Edit" }));
  expect(screen.getByRole("checkbox", { name: "Use this account’s posting defaults" })).toBeDisabled(); expect(f.native).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  expect(f.toast.error).toHaveBeenCalledWith("Boosted posting defaults are unavailable for this account. Refresh or choose an eligible account.");
  expect(request.mock.calls.some(([, options]) => options?.method === "PATCH")).toBe(false);
});
