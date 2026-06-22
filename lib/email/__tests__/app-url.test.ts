import { describe, it, expect, afterEach } from "vitest";
import { appUrl } from "@/lib/email/app-url";

const SAVED = {
  pub: process.env.NEXT_PUBLIC_APP_URL,
  auth: process.env.NEXTAUTH_URL,
};

afterEach(() => {
  // Restore the ambient env so other suites are unaffected.
  if (SAVED.pub === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
  else process.env.NEXT_PUBLIC_APP_URL = SAVED.pub;
  if (SAVED.auth === undefined) delete process.env.NEXTAUTH_URL;
  else process.env.NEXTAUTH_URL = SAVED.auth;
});

describe("appUrl", () => {
  it("falls back to the absolute production host when no env var is set", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXTAUTH_URL;
    expect(appUrl()).toBe("https://www.rippleugc.com");
  });

  it("never returns a relative/empty value (the x-webdoc bug)", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXTAUTH_URL;
    expect(appUrl()).toMatch(/^https:\/\//);
  });

  it("prefers NEXT_PUBLIC_APP_URL first", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://a.example";
    process.env.NEXTAUTH_URL = "https://b.example";
    expect(appUrl()).toBe("https://a.example");
  });

  it("uses NEXTAUTH_URL when NEXT_PUBLIC_APP_URL is absent", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    process.env.NEXTAUTH_URL = "https://b.example";
    expect(appUrl()).toBe("https://b.example");
  });

  it("treats an EMPTY-string env var as unset (|| not ??)", () => {
    process.env.NEXT_PUBLIC_APP_URL = "";
    process.env.NEXTAUTH_URL = "";
    expect(appUrl()).toBe("https://www.rippleugc.com");
  });

  it("strips a trailing slash so callers can compose `${appUrl()}/path`", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://x.example/";
    delete process.env.NEXTAUTH_URL;
    expect(appUrl()).toBe("https://x.example");
    expect(`${appUrl()}/posts/1`).toBe("https://x.example/posts/1");
  });
});
