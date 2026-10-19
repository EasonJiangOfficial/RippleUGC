/**
 * Admin Stats: the platform breakdown counts every posting platform, Facebook
 * and Snapchat included (A11, 2026-10-19). Source guard, the same idiom as
 * stripe-truncation-guard.test.ts: the route's 30-query Promise.all is not
 * worth mocking to prove four counts reach one array.
 */
import { expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const SRC = readFileSync(path.join(process.cwd(), "app/api/admin/usage/route.ts"), "utf8");

it("counts and charts Instagram, TikTok, Facebook and Snapchat posts", () => {
  for (const platform of ["INSTAGRAM", "TIKTOK", "FACEBOOK", "SNAPCHAT"]) expect(SRC).toContain(`connectedAccount: { platform: "${platform}" }`);
  const breakdown = SRC.slice(SRC.indexOf("platformBreakdown: ["), SRC.indexOf("],", SRC.indexOf("platformBreakdown: [")));
  expect(breakdown.match(/platform: "(\w+)"/g)).toEqual(['platform: "Instagram"', 'platform: "TikTok"', 'platform: "Facebook"', 'platform: "Snapchat"']);
});

it("F1: apiCalls.total counts Facebook and Snapchat too, so a Snapchat-only range is not 0", () => {
  expect(SRC).toContain("total: instagramPosts + tiktokPosts + facebookPosts + snapchatPosts,");
});
