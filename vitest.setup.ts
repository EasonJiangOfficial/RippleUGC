/**
 * Vitest setup file — runs once per worker before any test file.
 *
 * Environment-conditional: jsdom-specific globals (matchMedia, IntersectionObserver,
 * jest-dom matchers) are only wired up when the test file's environment is jsdom.
 * Node-env files (pure-helper tests) skip the jsdom block entirely and pay no cost.
 *
 * Detection: vitest exposes `import.meta.env.VITEST_POOL_ID` always, but the
 * canonical "am I in jsdom?" check is `typeof window !== 'undefined'`. We use
 * that so the file is safe to load under both environments.
 */

import { createRequire } from 'node:module';
import { afterEach, vi } from 'vitest';
import { isQaWorktree } from './scripts/qa/guard/qa-worktree';

// ⛔ THE GUARD, FORCED — for QA worktrees only.
//
// `package.json` ships `test = vitest run`, and that is what people type. The
// documented `NODE_OPTIONS=--require .../qa-preflight.cjs` line was correct and
// NOTHING made it happen: `env -u NODE_OPTIONS -u QA_GUARD npx vitest run …`
// ran 68 tests with no `[qa-preflight] sealed:` banner anywhere, i.e. with no
// rail at all, in the worktree that shares a box with the owner's production
// credentials. Documentation is not a rail; this line is.
//
// Keyed off the TREE (a `.env.qa` at the repo root), never off QA_GUARD — the
// hazard is the shell that forgot to export QA_GUARD. Inert on v2/catchup, on
// `main` and on the owner's machine, none of which have a `.env.qa`.
//
// The guard REFUSES (exit 1, reasons on stderr) when the environment is not the
// sealed one, so a bare `npx vitest run` in the QA worktree now fails closed
// instead of running unguarded. Load it with
// `scripts/qa/infra/qa.sh vitest <paths>`.
if (isQaWorktree()) {
  // Loaded WITHOUT its `--require` side effects so an unsealed run reports the
  // reasons instead of vitest's bare "process.exit unexpectedly called with 1".
  const previous = process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS;
  process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS = '1';
  const guard = createRequire(import.meta.url)('./scripts/qa/guard/qa-preflight.cjs');
  if (previous === undefined) delete process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS;
  else process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS = previous;

  const violations: string[] = guard.environmentViolations(process.env);
  if (violations.length > 0) {
    throw new Error(
      [
        'vitest refused to start: this is a sealed QA worktree and the environment is not the sealed one.',
        '',
        ...violations.map((v: string) => `  ${v}`),
        '',
        '  Run it through the one door:  scripts/qa/infra/qa.sh vitest <paths>',
        '  (docs/QA-ENV.md §3). `npx vitest run` on its own has no rails.',
      ].join('\n'),
    );
  }
  guard.installEgressGuard();
}

// Host overlays from `.env.qa` / `.env.local` are for the running app, not
// unit tests. They leak into assertions that never set the var:
//   MEDIA_CDN_URL        → getPublicUrl emits media.rippleugc.com instead of S3
//   TWO_FACTOR_ENABLED=false → /2fa/start returns {status:"ok"} (QA login valve)
//   OPENAI_BASE_URL      → embeddings/ask hit the Bedrock gateway, not api.openai.com
//   OPENAI_CHAT_MODEL    → ask pins gpt-oss-120b instead of gpt-5.6-luna
// Tests that NEED an overlay set it themselves (storage-url CDN cases;
// two-factor-kill-switch mocks the flag). Delete AFTER the QA preflight
// above so the sealed-env check still sees the real lane.
delete process.env.MEDIA_CDN_URL;
delete process.env.TWO_FACTOR_ENABLED;
delete process.env.OPENAI_BASE_URL;
delete process.env.OPENAI_CHAT_MODEL;

// Global guard: no test may ever construct a REAL ioredis client via
// lib/redis-pubsub.ts. That module's getPublisher() returns a module-level,
// never-closed client; five production modules (lib/capacity/instrument.ts,
// lib/capacity/counters.ts, lib/capacity/collectors.ts,
// lib/scrape/looter2-budget.ts, lib/inspiration/asr-budget.ts) plus
// createSubscriber() (used by app/api/posts/[id]/events/route.ts —
// lib/engagement/warmup-bot.ts and its SSE live-viewer route were deleted in
// the Tier B warmup-strip cleanup) all reach it. In an
// environment with no reachable Redis (CI has none), that client's 'error'
// event fires repeatedly for as long as the process lives, and a stray
// console write from one of those retries landing after a vitest worker
// tears down its environment produces
// `EnvironmentTeardownError: ... "onUserConsoleLog" was pending` — an
// unhandled error with ZERO failing tests (`N passed | 0 failed`, exit 1).
//
// Per-file `vi.mock("@/lib/redis-pubsub", ...)` mocks already exist in the
// test files that directly exercise these modules (e.g.
// lib/capacity/__tests__/counters.test.ts, the lib/scrape/__tests__ suite,
// the five lib/providers/__tests__/post-for-me-*.test.ts files) — those
// stay as explicit, self-documenting per-file coverage. This global mock is
// the backstop: any test file that reaches one of these modules WITHOUT its
// own mock (a future test, or the one gap found in
// worker/__tests__/popular-creator-daily-sync-budget.test.ts, which imports
// the real looter2-budget module and today happens not to build a client)
// gets a safe stub instead of a real connection attempt. A per-file
// `vi.mock` for the same module path is hoisted within that file and takes
// precedence over this setup-file mock for that file's module graph, so
// this does not fight the existing per-file mocks.
//
// Deliberately a STUB, not a throwing guard: lib/capacity/counters.ts's
// readUsageStrict() and lib/capacity/collectors.ts's zrange-based readers
// call getPublisher() without a try/catch (unlike incrUsage and
// captureRapidApiHeaders, which already guard it) — a getPublisher() that
// THROWS under vitest would break those call sites in any test that
// exercises them without its own mock. A stub client that resolves to inert
// defaults (empty string/array, 0, "OK") is safe everywhere: every consumer
// already treats "no data" as a legitimate Redis-came-back-empty result.
const redisPubsubStubClient = {
  on: () => redisPubsubStubClient,
  connect: async () => undefined,
  quit: async () => 'OK',
  disconnect: () => undefined,
  subscribe: async () => 0,
  unsubscribe: async () => 0,
  get: async () => null,
  set: async () => 'OK',
  incr: async () => 1,
  incrby: async () => 1,
  expire: async () => 1,
  getdel: async () => null,
  del: async () => 0,
  zadd: async () => 1,
  zrange: async () => [] as string[],
  zrem: async () => 1,
  info: async () => '',
  publish: async () => 0,
};
vi.mock('@/lib/redis-pubsub', () => ({
  getPublisher: () => redisPubsubStubClient,
  createSubscriber: () => redisPubsubStubClient,
  publishPostEvent: () => undefined,
}));

// Only run jsdom-specific setup when we're actually in a jsdom env.
if (typeof window !== 'undefined') {
  // jest-dom matchers (toBeInTheDocument, toHaveClass, etc.)
  // Use dynamic import so node-env tests don't load the file.
  await import('@testing-library/jest-dom/vitest');

  const { cleanup, configure } = await import('@testing-library/react');
  afterEach(() => {
    cleanup();
  });

  // ── waitFor timeout: raised from testing-library's 1000ms default ─────────
  //
  // WHY: this is a LOAD flake, not a correctness one, and it cost two false
  // red gates on unrelated PRs (app/brand/balance/page.test.tsx, then
  // app/admin/components/admin-inspiration-tab-review-queue.test.tsx). Both
  // pass 3/3 in isolation and fail only inside the full suite.
  //
  // The trap: vitest's `testTimeout: 30_000` (vitest.config.ts) does NOT
  // govern `waitFor`. testing-library keeps its own asyncUtilTimeout, default
  // **1000ms**, and it was configured nowhere in this repo. Under
  // `pool: 'forks'` + `fileParallelism: true`, ~2000 files contend for cores,
  // so a jsdom render + effect flush that takes ~50ms alone can exceed one
  // second — while vitest's 30s budget never trips and the failure surfaces
  // as a bare assertion miss with no hint that time was the cause.
  //
  // 5s is chosen to sit well under `testTimeout` so a genuinely-stuck
  // expectation still fails as a `waitFor` timeout (with its useful DOM dump)
  // rather than blowing the whole test's budget and losing that output.
  //
  // This does NOT weaken any assertion: `waitFor` still fails if the
  // condition never becomes true. It only stops the suite calling a slow
  // machine a broken one. A test that genuinely regresses still goes red — it
  // just takes up to 5s to say so.
  configure({ asyncUtilTimeout: 5_000 });

  // jsdom doesn't implement matchMedia — many components (animations, theme
  // switches, framer-motion) call it on mount. Stub it.
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }

  // jsdom doesn't implement IntersectionObserver — used by lazy loaders.
  if (!(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver) {
    class MockIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords(): unknown[] {
        return [];
      }
    }
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver =
      MockIntersectionObserver;
  }

  // jsdom doesn't implement ResizeObserver — framer-motion + many UI libs
  // call it on mount.
  if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = MockResizeObserver;
  }

  // jsdom doesn't implement EventSource, and PlannerSlideout opens one in a
  // mount effect (components/posts/PlannerSlideout.tsx — the live post-status
  // SSE stream). Without this, any suite that renders that component throws
  // `ReferenceError: EventSource is not defined`.
  //
  // This was a LATENT ORDER DEPENDENCY, not a new break: the affected suite
  // passes alone and passed in CI only because some earlier-loading file
  // happened to define the global first. Adding unrelated test files reshuffled
  // the order and it surfaced. Polyfilling here removes the ordering luck.
  //
  // Deliberately inert — no network, no reconnect timer, and `close()` is a
  // no-op — so a component's cleanup path runs unchanged and no test leaks an
  // open handle into teardown.
  if (!(globalThis as { EventSource?: unknown }).EventSource) {
    class MockEventSource {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      readonly url: string;
      readyState = MockEventSource.CONNECTING;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(url: string | URL) {
        this.url = String(url);
      }
      addEventListener() {}
      removeEventListener() {}
      close() {
        this.readyState = MockEventSource.CLOSED;
      }
    }
    (globalThis as { EventSource?: unknown }).EventSource = MockEventSource;
  }

  // jsdom HTMLElement doesn't implement scrollIntoView — used by many
  // focus-management hooks.
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = vi.fn();
  }

  // jsdom's HTMLCanvasElement.getContext is unimplemented: every call logs
  // "Error: Not implemented: HTMLCanvasElement.prototype.getContext" via
  // jsdom's virtual console (returning null/undefined) — several components
  // call it under jsdom (components/auth/RippleField.tsx,
  // components/fable/ChannelCanvas.tsx, components/fable/CausticCanvas.tsx,
  // components/posts/VideoThumbnail.tsx,
  // components/posts/VideoUploadSection.tsx,
  // components/posts/PlannerSlideout.tsx), so the trace prints on every full
  // suite run and buries real output. Tests already pass either way — this
  // is pure noise. Stub it so the RETURN VALUE stays identical (null) and
  // only the console spam goes away: do NOT return a fake 2d context object,
  // since components branch on `if (ctx)` and a truthy fake would flip that.
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => null,
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  // jsdom cannot navigate. An un-prevented anchor activation therefore
  // schedules a navigation on a TIMER, and jsdom throws
  // "Not implemented: navigation (except hash changes)" when that timer fires
  // — which is typically after the test that clicked has finished, and often
  // after the whole FILE has finished. The error then surfaces unattributed in
  // whichever suite happens to be running next, so it reads as a random
  // failure in innocent code. That is a cross-file flake, and it is exactly
  // the kind the merge gate must not have: a red run nobody can localise.
  //
  // Two test files already carried a local copy of this guard
  // (planner-review-link-ui, sidebar-onboarding-lock) with the mechanism
  // written out — the fix belongs here, once, for every file that renders a
  // link, rather than in each one that happens to notice.
  //
  // Scoped deliberately:
  //  - CAPTURE phase + preventDefault ONLY. Propagation is untouched, so a
  //    component's own click handler and any stopPropagation under test still
  //    run and are still observable.
  //  - Anchors with a real href only. A blanket preventDefault would also
  //    suppress checkbox/radio toggling and label activation, silently
  //    breaking tests that assert on them.
  //  - Pure hash links are left alone: jsdom implements those, and a test may
  //    legitimately depend on the hash changing.
  //
  // Nothing is lost by this: no test can assert a real navigation happened,
  // because jsdom never performs one.
  document.addEventListener(
    'click',
    (e) => {
      const anchor = (e.target as Element | null)?.closest?.('a[href]');
      if (!anchor) return;
      const href = anchor.getAttribute('href');
      if (!href || href.startsWith('#')) return;
      e.preventDefault();
    },
    true,
  );
}
