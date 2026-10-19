// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AdminSwelloMapping from "../AdminSwelloMapping";
const fetcher = vi.fn();
const ready = { available: true, reason: null, creatorUserId: "creator-c1", mapping: null };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeEach(() => { vi.stubGlobal("fetch", fetcher); fetcher.mockReset(); });
afterEach(() => vi.unstubAllGlobals());
it("shows unavailable setup without enabling a submit", async () => { fetcher.mockResolvedValue(response({ available: false, reason: "missing_configuration", creatorUserId: null, mapping: null })); render(<AdminSwelloMapping campaignId="c1" />); expect(await screen.findByText(/Server setup is required/)).toBeTruthy(); expect(screen.queryByRole("button", { name: "Verify creator link" })).toBeNull(); });
it("submits numeric provider ID with server-resolved creator and refreshes persisted status", async () => { fetcher.mockResolvedValueOnce(response(ready)).mockResolvedValueOnce(response({ id: "m1", campaignId: "c1", remoteCreatorId: 72 })).mockResolvedValueOnce(response({ ...ready, mapping: { remoteCreatorId: 72, revoked: false, lastSyncedAt: null, accounts: [] } })); render(<AdminSwelloMapping campaignId="c1" />); fireEvent.change(await screen.findByLabelText("Posting-service creator ID"), { target: { value: "72" } }); fireEvent.click(screen.getByRole("button", { name: "Verify creator link" })); expect(await screen.findByText(/Waiting for Benson/)).toBeTruthy(); expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ creatorUserId: "creator-c1", remoteCreatorId: 72 }); });
it("keeps failed mapping retryable and never shows a success from a malformed response", async () => { fetcher.mockResolvedValueOnce(response(ready)).mockResolvedValueOnce(response({})); render(<AdminSwelloMapping campaignId="c1" />); fireEvent.change(await screen.findByLabelText("Posting-service creator ID"), { target: { value: "72" } }); fireEvent.click(screen.getByRole("button", { name: "Verify creator link" })); expect(await screen.findByRole("alert")).toHaveTextContent("Mapping was not confirmed"); expect(screen.getByRole("button", { name: "Verify creator link" })).not.toBeDisabled(); });
it("treats malformed status as an error and supports refresh", async () => { fetcher.mockResolvedValueOnce(response({})).mockResolvedValueOnce(response(ready)); render(<AdminSwelloMapping campaignId="c1" />); expect(await screen.findByRole("alert")).toHaveTextContent("could not be loaded"); fireEvent.click(screen.getByRole("button", { name: "Refresh" })); expect(await screen.findByLabelText("Posting-service creator ID")).toBeTruthy(); });
it("ignores an old campaign status and mapping response after selection changes", async () => {
 let finishPost!: (value: Response) => void;
 fetcher.mockResolvedValueOnce(response(ready)).mockImplementationOnce(() => new Promise(resolve => { finishPost = resolve; })).mockResolvedValueOnce(response({ ...ready, creatorUserId: "creator-c2" }));
 const view = render(<AdminSwelloMapping campaignId="c1" />); fireEvent.change(await screen.findByLabelText("Posting-service creator ID"), { target: { value: "72" } }); fireEvent.click(screen.getByRole("button", { name: "Verify creator link" }));
 view.rerender(<AdminSwelloMapping campaignId="c2" />); await waitFor(() => expect(screen.getByLabelText("Posting-service creator ID")).toHaveValue(""));
 await act(async () => finishPost(response({ id: "old", campaignId: "c1", remoteCreatorId: 72 })));
 expect(fetcher).toHaveBeenCalledTimes(3); expect(screen.queryByText(/Identity verified/)).toBeNull();
});
it("labels mapped accounts by platform name, shows Instagram trial-reel state, and no stale 'not enabled' footer", async () => {
 fetcher.mockResolvedValue(response({ ...ready, mapping: { remoteCreatorId: 72, revoked: false, lastSyncedAt: null, accounts: [
  { id: "m-ig", platform: "INSTAGRAM", username: "kentinvests", state: "ready", reason: null, trialReelEligible: true },
  { id: "m-ig2", platform: "INSTAGRAM", username: "kentclips", state: "ready", reason: null, trialReelEligible: null },
  { id: "m-sc", platform: "SNAPCHAT", username: "kenthustles", state: "ready", reason: null, trialReelEligible: null },
 ] } }));
 render(<AdminSwelloMapping campaignId="c1" />);
 expect(await screen.findByText("Snapchat @kenthustles")).toBeTruthy();
 expect(screen.getByText("Instagram @kentinvests")).toBeTruthy();
 expect(screen.queryByText(/SNAPCHAT|INSTAGRAM/)).toBeNull();
 expect(screen.getAllByTestId("swello-mapping-trial-reels").map(n => n.textContent)).toEqual(["Trial reels: on", "Trial reels: unknown"]);
 expect(screen.queryByText(/Boosted publishing has not been enabled/)).toBeNull();
});
