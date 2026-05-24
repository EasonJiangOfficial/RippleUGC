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

// Only run jsdom-specific setup when we're actually in a jsdom env.
if (typeof window !== 'undefined') {
  // jest-dom matchers (toBeInTheDocument, toHaveClass, etc.)
  // Use dynamic import so node-env tests don't load the file.
  await import('@testing-library/jest-dom/vitest');

  const { cleanup } = await import('@testing-library/react');
  afterEach(() => {
    cleanup();
  });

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

  // jsdom HTMLElement doesn't implement scrollIntoView — used by many
  // focus-management hooks.
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = vi.fn();
  }
}
