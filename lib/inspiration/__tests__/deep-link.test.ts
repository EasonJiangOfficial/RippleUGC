import { describe, it, expect, afterEach, vi } from "vitest";
import { inspirationVideoPath, inspirationVideoUrl } from "@/lib/inspiration/deep-link";

afterEach(() => vi.unstubAllEnvs());

describe("inspiration deep link", () => {
  it("keys on the row id for both sources (TrendVideo and PublicCreatorVideo ids)", () => {
    expect(inspirationVideoPath("cmtrendvideo123")).toBe("/inspiration?video=cmtrendvideo123");
    expect(inspirationVideoPath("cmpubliccreatorvid456")).toBe("/inspiration?video=cmpubliccreatorvid456");
  });

  it("encodes the id", () => {
    expect(inspirationVideoPath("a b&c")).toBe("/inspiration?video=a%20b%26c");
  });

  it("is absolute on the app origin", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://www.rippleugc.com/");
    expect(inspirationVideoUrl("x1")).toBe("https://www.rippleugc.com/inspiration?video=x1");
  });
});
