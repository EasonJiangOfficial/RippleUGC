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

import { afterEach, vi } from 'vitest';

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
