/**
 * lib/__tests__/bucket-lockdown-guards.test.ts
 *
 * Cross-cutting guards for the "bucket blocks all public access" change.
 *
 * Two things are asserted here that no single-module test can:
 *
 *  1. SOURCE-TREE INVARIANT — exactly ONE file in the runtime tree is allowed
 *     to build an `https://…amazonaws.com/…` URL. Reintroducing a bare-bucket
 *     URL anywhere else fails this test by construction, which is the whole
 *     point: an unsigned fetch of the bare bucket is invisible in review and
 *     silently fatal once the bucket goes private.
 *  2. GUARD AGREEMENT — the three durable-host guards that used to each carry
 *     their own copy of the host list now share one definition, so they cannot
 *     drift apart again.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import {
  isDurableStorageHost,
  MEDIA_CDN_HOST,
  normalizeStoredMediaUrl,
} from "@/lib/storage-url";
import { isDurableThumbnailUrl } from "@/lib/inspiration/thumbnail-mirror";
import { isEmailSafeThumbnailUrl, emailVideoCard } from "@/lib/email/video-card";

const REPO_ROOT = join(__dirname, "..", "..");
const SCANNED_DIRS = ["app", "lib", "worker", "components", "hooks"];

/**
 * The ONLY file permitted to emit a bare-bucket URL. It is the documented
 * MEDIA_CDN_URL-unset fallback in `getPublicUrl`, and it is covered by its own
 * suite (lib/__tests__/storage-url.test.ts).
 */
const ALLOWED_CONSTRUCTORS = new Set(["lib/storage-url.ts"]);

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__") continue;
      walk(full, out);
    } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** Strip line comments / docblock lines so prose about S3 doesn't trip the scan. */
function isCommentLine(line: string): boolean {
  const t = line.trim();
  return t.startsWith("*") || t.startsWith("//") || t.startsWith("/*");
}

describe("source-tree invariant: bare-bucket URL construction is confined to one file", () => {
  it("no runtime module builds an https://…amazonaws.com URL except lib/storage-url.ts", () => {
    const offenders: string[] = [];
    for (const dir of SCANNED_DIRS) {
      for (const file of walk(join(REPO_ROOT, dir))) {
        const rel = relative(REPO_ROOT, file).split("\\").join("/");
        if (ALLOWED_CONSTRUCTORS.has(rel)) continue;
        const lines = readFileSync(file, "utf8").split("\n");
        lines.forEach((line, i) => {
          if (isCommentLine(line)) return;
          if (!line.includes("amazonaws.com")) return;
          if (!/https?:\/\//.test(line)) return;
          offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
      }
    }
    expect(
      offenders,
      "A bare-bucket URL is being constructed outside lib/storage-url.ts. " +
        "Use getPublicUrl() (request-time keys) or normalizeStoredMediaUrl() " +
        "(persisted values) instead — a bare-bucket URL 403s once the bucket " +
        "blocks public access.",
    ).toEqual([]);
  });

  it("the scan actually looks at real files (guards against a silently empty walk)", () => {
    const files = SCANNED_DIRS.flatMap((d) => walk(join(REPO_ROOT, d)));
    expect(files.length).toBeGreaterThan(200);
    expect(
      files.some((f) => f.endsWith("app/api/videos/serve/route.ts")),
    ).toBe(true);
  });
});

describe("the durable-host guards agree, because they share one definition", () => {
  const CORPUS = [
    "https://media.rippleugc.com/a.jpg",
    "https://cdn.media.rippleugc.com/a.jpg",
    "https://media.rippleugc.com.evil.test/a.jpg",
    "https://auto-ugc.s3.us-east-1.amazonaws.com/a.jpg",
    "https://s3.amazonaws.com/bucket/a.jpg",
    "https://scontent.cdninstagram.com/a.jpg",
    "https://i.ytimg.com/vi/x/hq.jpg",
    "https://evil.example.com/a.jpg",
  ];

  it("isDurableThumbnailUrl (mirror) === isDurableStorageHost (shared) for every case", () => {
    for (const url of CORPUS) {
      const host = new URL(url).hostname;
      expect(isDurableThumbnailUrl(url), url).toBe(isDurableStorageHost(host));
    }
  });

  it("isEmailSafeThumbnailUrl accepts exactly durable-storage ∪ YouTube thumbs", () => {
    for (const url of CORPUS) {
      const host = new URL(url).hostname;
      const expected =
        isDurableStorageHost(host) ||
        host === "i.ytimg.com" ||
        host === "img.youtube.com";
      expect(isEmailSafeThumbnailUrl(url), url).toBe(expected);
    }
  });
});

describe("email video card — the one path with no proxy and no heal route", () => {
  const ORIGINAL_ENV = { ...process.env };
  const BARE = "https://auto-ugc-test.s3.us-east-1.amazonaws.com";

  beforeEach(() => {
    process.env.MEDIA_CDN_URL = "https://media.rippleugc.com";
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  const input = {
    caption: "hello",
    platform: "INSTAGRAM",
    viewCount: 1234,
    thumbnailUrl: `${BARE}/thumbs/abc.jpg`,
  };

  it("renders a persisted bare-bucket thumbnail through the CDN host", () => {
    // The recipient's mail client fetches this src days later with no proxy,
    // no session and no retry — a bare-bucket src is a permanently broken
    // image once the bucket is private.
    const html = emailVideoCard(input);
    expect(html).toContain(`src="https://${MEDIA_CDN_HOST}/thumbs/abc.jpg"`);
    expect(html).not.toContain("amazonaws.com");
  });

  it("still renders the card body when MEDIA_CDN_URL is unset (dev)", () => {
    delete process.env.MEDIA_CDN_URL;
    const html = emailVideoCard(input);
    expect(html).toContain("1,234");
    expect(html).toContain("hello");
    // No CDN configured → nothing to swap to; the legacy host is kept rather
    // than a host being invented.
    expect(html).toContain(`src="${BARE}/thumbs/abc.jpg"`);
  });

  it("still DROPS an expiring platform CDN thumbnail rather than rendering it", () => {
    const html = emailVideoCard({
      ...input,
      thumbnailUrl: "https://scontent.cdninstagram.com/x.jpg?_nc_sig=abc",
    });
    expect(html).not.toContain("<img");
    expect(html).toContain("hello");
  });

  it("normalizeStoredMediaUrl is what makes the difference (direct assertion)", () => {
    expect(normalizeStoredMediaUrl(input.thumbnailUrl)).toBe(
      `https://${MEDIA_CDN_HOST}/thumbs/abc.jpg`,
    );
  });
});
