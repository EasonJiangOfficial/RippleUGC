/**
 * Finding #1 (HIGH) regression: ffmpeg/ffprobe binary resolution must be LAZY
 * and CRASH-PROOF.
 *
 * worker/index.ts imports transcode-for-instagram at boot. The
 * @ffmpeg-installer / @ffprobe-installer packages THROW inside their entrypoint
 * when the platform-specific optionalDependency was skipped (the Railpack build
 * for the publish worker skips it) — so a TOP-LEVEL `import`/`require` of those
 * packages would crash the entire worker at startup before any fallback could
 * apply. These tests pin the fix:
 *
 *   - importing the module NEVER throws, even when BOTH installer packages are
 *     absent/broken (the worker boots),
 *   - per-binary resolution order: env override → installer path → bare name,
 *   - a THROWING installer import degrades to the bare PATH name (ENOENT at
 *     spawn time → the callers' existing infra-failure fallback), never a crash,
 *   - resolution is memoized (each binary resolved once).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// transcode-for-instagram imports @/lib/storage at module load; stub it so the
// import graph never touches Supabase/env during these resolution tests.
vi.mock("@/lib/storage", () => ({
  downloadToLocalFile: vi.fn(),
  objectExists: vi.fn(),
  uploadLocalFile: vi.fn(),
}));

const ENV_KEYS = ["FFMPEG_PATH", "FFPROBE_PATH"] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.resetModules();
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.doUnmock("@ffmpeg-installer/ffmpeg");
  vi.doUnmock("@ffprobe-installer/ffprobe");
});

describe("ffmpeg/ffprobe lazy binary resolution", () => {
  it("does NOT throw at module load when BOTH installer packages are broken (worker boot survives)", async () => {
    // Simulate the Railpack case: the installer entrypoint throws because its
    // platform optionalDependency is missing.
    vi.doMock("@ffmpeg-installer/ffmpeg", () => {
      throw new Error("Cannot find module '@ffmpeg-installer/linux-x64'");
    });
    vi.doMock("@ffprobe-installer/ffprobe", () => {
      throw new Error("Cannot find module '@ffprobe-installer/linux-x64'");
    });

    // The require/import happens INSIDE the getters, not at load — so importing
    // the module must resolve without throwing regardless of broken installers.
    await expect(
      import("../transcode-for-instagram"),
    ).resolves.toBeDefined();
  });

  it("degrades to the bare PATH name when the installer import throws", async () => {
    vi.doMock("@ffmpeg-installer/ffmpeg", () => {
      throw new Error("optional dependency skipped");
    });
    vi.doMock("@ffprobe-installer/ffprobe", () => {
      throw new Error("optional dependency skipped");
    });

    const mod = await import("../transcode-for-instagram");
    expect(await mod.getFfmpegBin()).toBe("ffmpeg");
    expect(await mod.getFfprobeBin()).toBe("ffprobe");
  });

  it("uses the installer-provided path when the package loads cleanly", async () => {
    vi.doMock("@ffmpeg-installer/ffmpeg", () => ({
      default: { path: "/nm/@ffmpeg-installer/bin/ffmpeg" },
      path: "/nm/@ffmpeg-installer/bin/ffmpeg",
    }));
    vi.doMock("@ffprobe-installer/ffprobe", () => ({
      default: { path: "/nm/@ffprobe-installer/bin/ffprobe" },
      path: "/nm/@ffprobe-installer/bin/ffprobe",
    }));

    const mod = await import("../transcode-for-instagram");
    expect(await mod.getFfmpegBin()).toBe("/nm/@ffmpeg-installer/bin/ffmpeg");
    expect(await mod.getFfprobeBin()).toBe("/nm/@ffprobe-installer/bin/ffprobe");
  });

  it("env override WINS over a valid installer path", async () => {
    process.env.FFMPEG_PATH = "/usr/bin/ffmpeg";
    process.env.FFPROBE_PATH = "/usr/bin/ffprobe";
    // Even a perfectly good installer must be ignored when the env var is set.
    vi.doMock("@ffmpeg-installer/ffmpeg", () => ({ path: "/nm/ffmpeg" }));
    vi.doMock("@ffprobe-installer/ffprobe", () => ({ path: "/nm/ffprobe" }));

    const mod = await import("../transcode-for-instagram");
    expect(await mod.getFfmpegBin()).toBe("/usr/bin/ffmpeg");
    expect(await mod.getFfprobeBin()).toBe("/usr/bin/ffprobe");
  });

  it("ignores a blank/whitespace env override (falls through to the installer path)", async () => {
    process.env.FFPROBE_PATH = "   ";
    vi.doMock("@ffprobe-installer/ffprobe", () => ({ path: "/nm/ffprobe" }));

    const mod = await import("../transcode-for-instagram");
    expect(await mod.getFfprobeBin()).toBe("/nm/ffprobe");
  });

  it("falls back to the bare name when the installer exports an empty path", async () => {
    vi.doMock("@ffprobe-installer/ffprobe", () => ({ path: "" }));

    const mod = await import("../transcode-for-instagram");
    expect(await mod.getFfprobeBin()).toBe("ffprobe");
  });

  it("memoizes: each binary is resolved once and returns a stable value", async () => {
    vi.doMock("@ffprobe-installer/ffprobe", () => ({ path: "/nm/ffprobe" }));

    const mod = await import("../transcode-for-instagram");
    const a = await mod.getFfprobeBin();
    const b = await mod.getFfprobeBin();
    expect(a).toBe(b);
    expect(a).toBe("/nm/ffprobe");
  });
});
