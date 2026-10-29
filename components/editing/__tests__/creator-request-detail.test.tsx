// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { openOptions, pickOption } from "@/__tests__/helpers/select-field";
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
import { CreatorEditRequestDetail } from "../CreatorEditRequestDetail";
const fetchMock = vi.fn();
const row = { id: "request-a", state: "AVAILABLE", title: "Existing request", notes: "  Keep this original\nsecond line  ", caption: null, campaignId: null, referenceVideoId: "ref", referenceVideoSnapshot: null,
  assets: [], creditsCharged: 4, refundedAt: null, claimDeadlineAt: "2026-09-09T12:00:00Z", deliveryDeadlineAt: null, claimedAt: null, deliveredAt: null, deliveryNote: null, hasDelivery: false, addedScheduledPostId: null, scheduledPostId: null, reclaimCount: 0, createdAt: "2026-09-07T12:00:00Z" };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("fetch", fetchMock); fetchMock.mockResolvedValue(response({ request: row, campaigns: [], canMutate: true })); });
it("renders original unlinked request without any new-upload or submission control", async () => {
  render(<CreatorEditRequestDetail requestId="request-a" />);
  await screen.findByRole("heading", { name: "Existing request" });
  expect(screen.getByText(/Keep this original/).textContent).toBe(row.notes);
  expect(screen.queryByText("Send to editors")).toBeNull();
  expect(document.querySelector('input[type="file"]')).toBeNull();
  expect(screen.getByText("Withdraw and refund")).toBeTruthy();
});
it("blocks double submission while a withdrawal is pending", async () => {
  let settle!: (value: Response) => void;
  fetchMock.mockImplementation((_url, init) => init?.method === "DELETE" ? new Promise((resolve) => { settle = resolve; }) : Promise.resolve(response({ request: row, campaigns: [], canMutate: true })));
  render(<CreatorEditRequestDetail requestId="request-a" />);
  const button = await screen.findByText("Withdraw and refund");
  fireEvent.click(button); fireEvent.click(button);
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
  settle(response({ ok: true }));
  await waitFor(() => expect(button).not.toBeDisabled());
});
it("hides mutation controls in an impersonated read", async () => {
  fetchMock.mockResolvedValue(response({ request: row, campaigns: [], canMutate: false }));
  render(<CreatorEditRequestDetail requestId="request-a" />);
  await screen.findByRole("heading", { name: "Existing request" });
  expect(screen.queryByText("Withdraw and refund")).toBeNull();
});
it("does not show the previous request when navigation changes its ID", async () => {
  fetchMock.mockImplementation((url) => String(url).includes("request-b") ? Promise.resolve(response({ error: "Editor request not found." }, 404)) : Promise.resolve(response({ request: row, campaigns: [], canMutate: true })));
  const view = render(<CreatorEditRequestDetail requestId="request-a" />);
  await screen.findByRole("heading", { name: "Existing request" });
  view.rerender(<CreatorEditRequestDetail requestId="request-b" />);
  await screen.findByRole("alert");
  expect(screen.queryByText(/Keep this original/)).toBeNull();
});
it("does not replay an old request refresh after navigation during withdrawal", async () => {
  let settle!: (value: Response) => void;
  fetchMock.mockImplementation((url, init) => init?.method === "DELETE" ? new Promise((resolve) => { settle = resolve; }) : Promise.resolve(response({ request: { ...row, id: String(url).includes("request-b") ? "request-b" : "request-a", title: String(url).includes("request-b") ? "Second request" : "Existing request" }, campaigns: [], canMutate: true })));
  const view = render(<CreatorEditRequestDetail requestId="request-a" />);
  fireEvent.click(await screen.findByText("Withdraw and refund"));
  view.rerender(<CreatorEditRequestDetail requestId="request-b" />);
  await screen.findByRole("heading", { name: "Second request" });
  settle(response({ ok: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByRole("heading", { name: "Second request" })).toBeTruthy();
  expect(fetchMock.mock.calls.filter(([url, init]) => String(url).includes("request-a/detail") && !init?.method)).toHaveLength(1);
});
it("requests the existing owner-signed delivery only when the creator opens it", async () => {
  fetchMock.mockImplementation((url) => Promise.resolve(response(String(url).endsWith("/delivery") ? { url: "https://local.invalid/signed-finished-cut" } : { request: { ...row, state: "DELIVERED", hasDelivery: true }, campaigns: [], canMutate: true })));
  render(<CreatorEditRequestDetail requestId="request-a" />);
  const button = await screen.findByText("Open finished cut");
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/delivery"))).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(document.querySelector("video")?.getAttribute("src")).toBe("https://local.invalid/signed-finished-cut"));
});
it("opens and adds a selected finished video by delivery index", async () => {
  const request = { ...row, state: "DELIVERED", hasDelivery: true, videoCount: 2, deliveries: [{ index: 0, assetPath: "a", addedScheduledPostId: null }, { index: 1, assetPath: "b", addedScheduledPostId: null }] };
  fetchMock.mockImplementation((url, init) => Promise.resolve(response(init?.method === "POST" ? { ok: true } : String(url).includes("/delivery?index=1") ? { url: "https://local.invalid/second" } : { request, campaigns: [{ id: "deal", name: "Deal" }], canMutate: true })));
  render(<CreatorEditRequestDetail requestId="request-a" />);
  await screen.findByText("2 finished videos delivered");
  fireEvent.click(screen.getAllByText("Preview / download")[1]);
  await waitFor(() => expect(document.querySelector("video")?.getAttribute("src")).toBe("https://local.invalid/second"));
  // The standard dropdown (owner 2026-10-29): open it, then pick the deal.
  // The menu also lists "Choose a UGC Deal" (the clear row); the deal row's
  // name is its initial tile "D" plus "Deal", so anchor both ends.
  await pickOption(screen.getByRole("combobox"), /^D ?Deal$/);
  fireEvent.click(screen.getAllByText("Add to planner")[1]);
  await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith("/add-to-planner") && JSON.parse(String(init?.body)).deliveryIndex === 1)).toBe(true));
  const add = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/add-to-planner"));
  expect(JSON.parse(String(add?.[1]?.body)).campaignId).toBe("deal");
});
it("lets the creator clear the deal again, as the native empty option did", async () => {
  const request = { ...row, state: "DELIVERED", hasDelivery: true, videoCount: 2, deliveries: [{ index: 0, assetPath: "a", addedScheduledPostId: null }, { index: 1, assetPath: "b", addedScheduledPostId: null }] };
  fetchMock.mockImplementation(() => Promise.resolve(response({ request, campaigns: [{ id: "deal", name: "Deal" }], canMutate: true })));
  render(<CreatorEditRequestDetail requestId="request-a" />);
  await screen.findByText("2 finished videos delivered");
  const picker = screen.getByRole("combobox");
  await pickOption(picker, /^D ?Deal$/);
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Add to planner" })[0]).toBeEnabled());
  const chooseDeal = openOptions(picker).find((o) => o.textContent === "Choose a UGC Deal");
  expect(chooseDeal).toBeDefined();
  fireEvent.click(chooseDeal!);
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Add to planner" })[0]).toBeDisabled());
});
