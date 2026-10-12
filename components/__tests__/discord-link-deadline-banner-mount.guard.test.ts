/**
 * Where the Discord link-deadline row is mounted: once, in the app shell,
 * behind `showAnnouncements` (never under act-as, where dismissing would spend
 * the acted-as creator's one viewing), and never for a scoped admin.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  join(process.cwd(), "components/layout/AppLayout.tsx"),
  "utf8",
);

describe("DiscordLinkDeadlineBanner mount", () => {
  it("is imported and mounted exactly once", () => {
    expect(source).toContain(
      'import { DiscordLinkDeadlineBanner } from "@/components/DiscordLinkDeadlineBanner";',
    );
    expect(source.match(/<DiscordLinkDeadlineBanner \/>/g)).toHaveLength(1);
  });

  it("sits behind showAnnouncements and the scoped-admin check", () => {
    const at = source.indexOf("<DiscordLinkDeadlineBanner />");
    const before = source.slice(at - 200, at);
    expect(before).toContain("showAnnouncements");
    expect(before).toContain("!hasAnyAdminGrant(adminCapabilities)");
  });

  it("is on the shell branch, after the V2 launch row", () => {
    expect(source.indexOf("<DiscordLinkDeadlineBanner />")).toBeGreaterThan(
      source.lastIndexOf("<V2LaunchBanner />"),
    );
    expect(source.indexOf("if (isShellLessPage) {")).toBeLessThan(
      source.indexOf("<DiscordLinkDeadlineBanner />"),
    );
  });
});
