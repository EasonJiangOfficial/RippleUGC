/**
 * Where the Discord rejoin row is mounted: once, in the app shell, behind
 * `showAnnouncements` and the scoped-admin check, after the deadline row.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(join(process.cwd(), "components/layout/AppLayout.tsx"), "utf8");

describe("DiscordRejoinBanner mount", () => {
  it("is imported and mounted exactly once", () => {
    expect(source).toContain('import { DiscordRejoinBanner } from "@/components/DiscordRejoinBanner";');
    expect(source.match(/<DiscordRejoinBanner \/>/g)).toHaveLength(1);
  });

  it("sits behind showAnnouncements and the scoped-admin check", () => {
    const at = source.indexOf("<DiscordRejoinBanner />");
    const before = source.slice(at - 200, at);
    expect(before).toContain("showAnnouncements");
    expect(before).toContain("!hasAnyAdminGrant(adminCapabilities)");
  });

  it("comes after the deadline row", () => {
    expect(source.indexOf("<DiscordRejoinBanner />")).toBeGreaterThan(
      source.indexOf("<DiscordLinkDeadlineBanner />"),
    );
  });
});
