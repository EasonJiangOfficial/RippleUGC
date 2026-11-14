/**
 * The MCP connector (Claude / ChatGPT) mode: OFF | ADMIN | ALL. An absent
 * SiteSettings row, and a fresh database, must never open the connector.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { siteSettings: { findUnique } },
}));

import { getSiteSettings, invalidateSettingsCache } from "@/lib/site-settings";

beforeEach(() => {
  findUnique.mockReset();
  invalidateSettingsCache();
});

describe("mcpConnectorMode", () => {
  it("an absent row reads OFF", async () => {
    findUnique.mockResolvedValue(null);
    expect((await getSiteSettings({ fresh: true })).mcpConnectorMode).toBe("OFF");
  });

  it("a stored value is returned as stored", async () => {
    findUnique.mockResolvedValue({ id: "global", mcpConnectorMode: "ADMIN" });
    expect((await getSiteSettings({ fresh: true })).mcpConnectorMode).toBe("ADMIN");
  });
});
