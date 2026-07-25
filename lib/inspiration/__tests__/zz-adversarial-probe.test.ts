import { describe, it } from "vitest";
import { mediaKeyFromUrl } from "@/lib/inspiration/media-key";

const probes = [
  "https://youtu.be/dQw4w9WgXcQ",
  "https://youtu.be/shorts/AAAAAAAAAAA",
  "https://youtu.be/shorts/BBBBBBBBBBB",
  "https://youtu.be/live/AAAAAAAAAAA",
  "https://youtu.be/live/BBBBBBBBBBB",
  "https://youtu.be/watch?v=AAAAAAAAAAA",
  "https://youtu.be/watch?v=BBBBBBBBBBB",
  "https://youtu.be/playlist?list=PL111",
  "https://youtu.be/playlist?list=PL222",
  "https://www.youtube.com/live/AAAAAAAAAAA",
  "https://www.instagram.com/reel/ABC%2D123/",
  "https://www.instagram.com/reel/ABC/",
  "https://www.instagram.com/reel/ABC.123/",
  "https://www.instagram.com/username/reel/ABC123/",
  "https://www.instagram.com/reel/ABC123/?img_index=2",
  "https://www.instagram.com/p/ABC123/c/17900000000000000/",
  "https://www.instagram.com/stories/highlights/reel/ABC123/",
  "https://www.instagram.com/reel/ABC123",
  "https://www.instagram.com/reels/ABC123/",
  "https://www.instagram.com/p/ABC123/",
  "https://www.instagram.com/tv/ABC123/",
  "https://l.instagram.com/reel/ABC123/",
  "https://www.instagram.com//reel//ABC123//",
  "https://www.tiktok.com/@alice/video/7123456789012345678",
  "https://www.tiktok.com/@bob/video/7123456789012345678",
  "https://m.tiktok.com/v/7123456789012345678.html",
  "https://www.tiktok.com/@u/video/7123456789012345678/comment/999",
  "https://www.tiktok.com/@u/photo/7123456789012345678",
  "https://www.tiktok.com/t/ZTabc123/",
  "https://vm.tiktok.com/ZMabc123/",
  "https://www.youtube.com/watch?v=abc&v=def",
  "https://www.youtube.com/watch?V=ABC123",
  "https://www.youtube.com/embed/dQw4w9WgXcQ",
  "https://youtube.com.evil.com/watch?v=abc",
  "https://www.instagram.com.evil.com/reel/ABC123/",
  "  https://www.instagram.com/reel/ABC123/  ",
  "HTTPS://WWW.INSTAGRAM.COM/REEL/ABC123/",
];

describe("adversarial probe", () => {
  it("prints keys", () => {
    const byKey = new Map<string, string[]>();
    for (const p of probes) {
      const k = mediaKeyFromUrl(p);
      const key = k ? k.key : "NULL";
      console.log(`${key.padEnd(34)} <= ${p}`);
      if (key !== "NULL") {
        byKey.set(key, [...(byKey.get(key) ?? []), p]);
      }
    }
    console.log("\n--- collisions (same key, >1 distinct url) ---");
    for (const [k, urls] of byKey) {
      if (urls.length > 1) console.log(`${k}\n   ${urls.join("\n   ")}`);
    }
  });
});
