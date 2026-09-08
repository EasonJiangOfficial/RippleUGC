import { expect, it } from "vitest";
import { swelloNativePostIdentity } from "../native-post-identity";

it.each([
  ["INSTAGRAM", "https://www.instagram.com/reel/ABC_123/", "ABC_123"],
  ["INSTAGRAM", "https://instagram.com/p/ABC_123/?tracking=ignored", "ABC_123"],
  ["TIKTOK", "https://www.tiktok.com/@fixture/video/7669020955728989458", "7669020955728989458"],
  ["TIKTOK", "https://tiktok.com/@fixture/video/7669020955728989458/?x=1", "7669020955728989458"],
  ["YOUTUBE", "https://www.youtube.com/watch?v=AbCdEf123_-&x=1", "AbCdEf123_-"],
  ["YOUTUBE", "https://youtube.com/shorts/AbCdEf123_-/", "AbCdEf123_-"],
])("extracts %s native ID from %s", (platform, url, id) => {
  expect(swelloNativePostIdentity(url, platform)).toBe(id);
});
it.each([
  ["FACEBOOK", "https://facebook.com/reel/123"],
  ["INSTAGRAM", "https://youtube.com/shorts/AbCdEf123_-"],
  ["YOUTUBE", "https://youtube.com.evil.invalid/watch?v=AbCdEf123_-"],
  ["TIKTOK", "https://user:secret@tiktok.com/@fixture/video/123"],
  ["TIKTOK", "https://tiktok.com/@fixture/video/not-a-number"],
  ["YOUTUBE", "youtube_123"],
])("refuses mismatched or unsafe %s URL %s", (platform, url) => {
  expect(swelloNativePostIdentity(url, platform)).toBeNull();
});
