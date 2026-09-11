/**
 * lib/swello/__tests__/consent-is-not-ownership.test.ts
 *
 * ═══ THE DEFECT THIS FILE EXISTS FOR ══════════════════════════════════════
 * `PostTarget.swelloUseAccountDefaults` is CONSENT — *"post this with my Swello
 * account defaults, when Swello posts it"*. It was being read as OWNERSHIP.
 *
 * A consenting post was stamped `publishTransport = "SWELLO_PENDING"` even with
 * `SWELLO_SCHEDULE_DISPATCH_ENABLED` off. Legacy publishing then refused it
 * (lib/swello/publish-transport.ts), Swello's ready-post answered DISABLED
 * (lib/swello/ready-post.ts), three legacy fences excluded it BY CONSENT so no
 * sweep could rescue it, and creation had skipped its charge on the theory that
 * a Swello authorization — which never ran — would bill it. The post died
 * silently AND unbilled, in production, with every rollout flag off.
 *
 * The invariant this file pins: `publishTransport` is the single source of
 * truth for who owns a post; `selectSwelloTransportInTx` is the only place that
 * may grant that ownership; and it may grant it only when Swello can actually
 * deliver. Consent decides SETTINGS and never a rail.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11). The dispatch gate is the ONE admin
// kill switch `SiteSettings.swelloEnabled`, not `SWELLO_SCHEDULE_DISPATCH_ENABLED`.
// e56dd3e84's ruling is UNCHANGED and every case below still pins it: consent
// (`swelloUseAccountDefaults`) may not select the Swello transport while Swello
// cannot deliver, whatever the reason it cannot. Only the lever moved.
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled) }));
import {
  LEGACY_TRANSPORT_WHERE,
  SWELLO_PENDING_TRANSPORT,
  selectSwelloTransportInTx,
  swelloTransportSelectionEnabled,
} from "@/lib/swello/transport-selection";

type Row = {
  userId: string;
  premiumRail: boolean;
  status: string;
  publishTransport: string | null;
  publishJobId: string | null;
  publishHandoff: string | null;
};

const POST = "post-1";
const USER = "user-1";

function fakeTx(over: Partial<Row> = {}, opts: { consent?: boolean; mapped?: boolean } = {}) {
  const row: Row = {
    userId: USER,
    premiumRail: true,
    status: "SCHEDULED",
    publishTransport: null,
    publishJobId: null,
    publishHandoff: null,
    ...over,
  };
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(row, data);
    return row;
  });
  const targetSelect = vi.fn();
  const tx = {
    $queryRaw: vi.fn(async () => []),
    scheduledPost: { findUnique: vi.fn(async () => ({ ...row })), update },
    postTarget: {
      findMany: vi.fn(async (args: { select?: Record<string, unknown> }) => {
        targetSelect(args.select);
        return [{ connectedAccountId: "acct-1", swelloUseAccountDefaults: opts.consent ?? false }];
      }),
    },
    swelloAccountMapping: { findFirst: vi.fn(async () => (opts.mapped ? { id: "map-1" } : null)) },
  };
  return { tx, row, update, targetSelect };
}

const run = (f: ReturnType<typeof fakeTx>) =>
  selectSwelloTransportInTx(f.tx as never, { scheduledPostId: POST, userId: USER });

beforeEach(() => {
  vi.unstubAllEnvs();
  swelloSwitch.enabled = false;
  vi.stubEnv("SWELLO_API_KEY", "");
});

describe("selection may not hand a post to a service that cannot send it", () => {
  it("refuses a CONSENTING post while dispatch is off, and stamps nothing", async () => {
    swelloSwitch.enabled = false;
    vi.stubEnv("SWELLO_API_KEY", "synthetic");
    const f = fakeTx({}, { consent: true, mapped: true });

    expect(await run(f)).toBe(false);
    expect(f.update).not.toHaveBeenCalled();
    expect(f.row.publishTransport).toBeNull();
  });

  it("refuses a CONSENTING post when the switch is on but no credential exists", async () => {
    swelloSwitch.enabled = true;
    const f = fakeTx({}, { consent: true, mapped: true });

    expect(await run(f)).toBe(false);
    expect(f.update).not.toHaveBeenCalled();
  });

  it("refuses a CONSENTING post with no account mapping — consent is not an address", async () => {
    swelloSwitch.enabled = true;
    vi.stubEnv("SWELLO_API_KEY", "synthetic");
    const f = fakeTx({}, { consent: true, mapped: false });

    expect(await run(f)).toBe(false);
    expect(f.update).not.toHaveBeenCalled();
  });

  it("selects a mapped post once Swello can deliver, consent or not", async () => {
    swelloSwitch.enabled = true;
    vi.stubEnv("SWELLO_API_KEY", "synthetic");
    for (const consent of [true, false]) {
      const f = fakeTx({}, { consent, mapped: true });
      expect(await run(f)).toBe(true);
      expect(f.update).toHaveBeenCalledOnce();
      expect(f.row.publishTransport).toBe(SWELLO_PENDING_TRANSPORT);
    }
  });

  it("does not even read the consent column any more", async () => {
    swelloSwitch.enabled = true;
    vi.stubEnv("SWELLO_API_KEY", "synthetic");
    const f = fakeTx({}, { consent: true, mapped: true });
    await run(f);
    expect(f.targetSelect).toHaveBeenCalledWith({ connectedAccountId: true });
  });

  it("still answers from a stored transport before anything else", async () => {
    const owned = fakeTx({ publishTransport: SWELLO_PENDING_TRANSPORT });
    expect(await run(owned)).toBe(true);
    const foreign = fakeTx({ publishTransport: "SOMETHING_ELSE" });
    expect(await run(foreign)).toBe(false);
    for (const f of [owned, foreign]) expect(f.update).not.toHaveBeenCalled();
  });

  it("asks one question about whether Swello can deliver: the switch AND a key", async () => {
    for (const [enabled, key, expected] of [
      [true, "synthetic", true],
      [true, "", false],
      [false, "synthetic", false],
      [false, "", false],
    ] as const) {
      swelloSwitch.enabled = enabled;
      vi.stubEnv("SWELLO_API_KEY", key);
      expect(await swelloTransportSelectionEnabled()).toBe(expected);
    }
  });

  // The end-to-end fail-safe — a settings read that THROWS must select NOTHING
  // for Swello, so the post stays on the fully-working legacy rail — is proved
  // against the REAL reader and a throwing database in
  // `swello-kill-switch-fail-safe.test.ts`; this file mocks the reader, so it
  // could only prove its own mock here.
});

/**
 * ⛳ THE ROOT FIX, GUARDED IN THE SHARED PLACE. Every legacy claim/CAS/handoff
 * asks ONE question about ownership, and `LEGACY_TRANSPORT_WHERE` is the whole
 * of it. The three fences that keyed off consent instead
 * (lib/scheduling/enqueue.ts twice, lib/posts/recover-scheduled.ts once) are
 * why refusing to stamp the transport was not enough on its own: a consenting
 * row stayed excluded from the legacy rails whatever `publishTransport` said.
 */
describe("no legacy fence keys off consent", () => {
  it("LEGACY_TRANSPORT_WHERE is publishTransport alone, and frozen", () => {
    expect(LEGACY_TRANSPORT_WHERE).toEqual({ publishTransport: null });
    expect(Object.isFrozen(LEGACY_TRANSPORT_WHERE)).toBe(true);
  });

  it("no source file fences a claim on `targets: { none: { swelloUseAccountDefaults", () => {
    const roots = ["lib", "worker", "app/api"];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
          if (entry === "__tests__" || entry === "node_modules") continue;
          walk(path);
          continue;
        }
        if (!path.endsWith(".ts") && !path.endsWith(".tsx")) continue;
        // Comments are stripped first — this very fence is quoted in the
        // `DO NOT ADD IT BACK` note on `LEGACY_TRANSPORT_WHERE`, and a rule
        // that cannot be written down is a rule nobody can follow.
        const src = readFileSync(path, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, "");
        // The exact shape of the fence, with any whitespace: a relation filter
        // that excludes (or requires) a row by its targets' consent.
        if (/targets:\s*\{\s*(none|some)\s*:\s*\{\s*swelloUseAccountDefaults/.test(src)) offenders.push(path);
      }
    };
    for (const root of roots) walk(root);
    expect(offenders).toEqual([]);
  });
});
