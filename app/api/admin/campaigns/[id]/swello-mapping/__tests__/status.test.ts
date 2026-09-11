import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ auth: vi.fn(), campaign: vi.fn(), mapping: vi.fn(), partners: vi.fn() }));
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11): the gate is the ONE admin kill switch
// `SiteSettings.swelloEnabled`, not `SWELLO_ACCOUNT_SYNC_ENABLED`. The two
// refusal reasons this route reports — "disabled" vs "missing_configuration" —
// are unchanged and still separately exercised: the switch and the credential
// are different questions, and `SWELLO_API_KEY` stays in the environment.
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled) }));

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: f.auth }));
vi.mock("@/lib/prisma", () => ({ prisma: { campaign: { findUnique: f.campaign }, swelloCreatorMapping: { findUnique: f.mapping }, connectedAccount: { findMany: f.partners } } }));
import { GET } from "../route";
const call = () => GET(new Request("http://localhost/api/admin/campaigns/c/swello-mapping"), { params: Promise.resolve({ id: "c" }) });
beforeEach(() => { vi.resetAllMocks(); swelloSwitch.enabled = true; vi.stubEnv("SWELLO_API_KEY", "fixture-key"); f.auth.mockResolvedValue({ error: null }); f.campaign.mockResolvedValue({ userId: "u", fulfilment: "BOOSTED", archivedAt: null, user: { role: "CREATOR" } }); f.mapping.mockResolvedValue(null); f.partners.mockResolvedValue([]); });
afterEach(() => vi.unstubAllEnvs());
it.each([401, 403])("refuses status read %s before any DB access", async status => { f.auth.mockResolvedValue({ error: new Response(null, { status }) }); expect((await call()).status).toBe(status); expect(f.campaign).not.toHaveBeenCalled(); });
it("does not touch uninstalled mapping tables while the switch or key is absent", async () => { swelloSwitch.enabled = false; expect(await (await call()).json()).toMatchObject({ available: false, reason: "disabled" }); swelloSwitch.enabled = true; vi.stubEnv("SWELLO_API_KEY", ""); expect(await (await call()).json()).toMatchObject({ available: false, reason: "missing_configuration" }); expect(f.mapping).not.toHaveBeenCalled(); });
it("returns the persisted campaign owner, never a query supplied owner", async () => { const response = await call(); expect(await response.json()).toMatchObject({ available: true, creatorUserId: "u", mapping: null }); expect(response.headers.get("Cache-Control")).toBe("no-store"); });
it("hides a mapping whose ownership no longer matches", async () => { f.mapping.mockResolvedValue({ creatorUserId: "other" }); expect(await (await call()).json()).toMatchObject({ available: false, mapping: null }); });
it("reports missing schema honestly instead of an empty successful mapping", async () => { f.mapping.mockRejectedValue(new Error("private DB details")); const response = await call(); expect(response.status).toBe(503); expect(await response.json()).toEqual({ available: false, reason: "database_unavailable", creatorUserId: null, mapping: null }); });
it("projects linked, warming and disconnected rows without credentials", async () => { const base = { platform: "INSTAGRAM", remoteAccountId: 7, schedulable: true, unschedulableReason: null, connectedAccount: { id: "a", username: "fixture", userId: "u", campaignId: "c", providerAccountId: "7", disconnectedAt: null } }; f.mapping.mockResolvedValue({ creatorUserId: "u", remoteCreatorId: 6, revokedAt: null, lastSyncedAt: null, accounts: [{ ...base, id: "1" }, { ...base, id: "2", schedulable: false, unschedulableReason: "warming" }, { ...base, id: "3", connectedAccount: null }] }); f.partners.mockResolvedValue([{ id: "a" }]); const data = await (await call()).json(); expect(data.mapping.accounts.map((a: { state: string }) => a.state)).toEqual(["ready", "waiting", "disconnected"]); expect(JSON.stringify(data)).not.toMatch(/fixture-key|accessToken|providerAccountId/); });
