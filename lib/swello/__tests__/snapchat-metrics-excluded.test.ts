import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { swelloNativePostIdentity } from "../native-post-identity";
import { readSwelloMetrics } from "../metrics-read";

// D9: Snapchat posts settle PUBLISHED, but no views, links or earnings are
// imported for them (no URL shape or stats exist yet).
it("a Snapchat link is never a native post identity", () => {
  expect(swelloNativePostIdentity("https://www.snapchat.com/spotlight/abc", "SNAPCHAT")).toBeNull();
});

it("the metrics read never asks Swello for Snapchat rows", async () => {
  const posts = vi.fn();
  const result = await readSwelloMetrics({ client: { posts }, identity: { platform: "SNAPCHAT" }, maxRequests: 1, deadline: Date.now() + 1000, shouldContinue: () => true } as never);
  expect(posts).not.toHaveBeenCalled();
  expect(result).toMatchObject({ requests: 0, observation: null });
});

it.each(["metrics-sync.ts", "metrics-read.ts", "native-post-identity.ts", "boosted-metrics-origin.ts", "platform-post-link.ts"])("%s keeps the three-platform list without SNAPCHAT", file => {
  const source = readFileSync(join(process.cwd(), "lib/swello", file), "utf8");
  expect(source).toMatch(/["']INSTAGRAM["'], ["']TIKTOK["'], ["']YOUTUBE["']/);
  expect(source).not.toMatch(/["']SNAPCHAT["']/);
});
