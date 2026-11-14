import { expect, type Page } from '@playwright/test';

/** Set up the shared creator through the same self-checkoff API as the UI.
 * These tests exercise features after setup; signup/onboarding journeys use
 * separate identities. A stored onboardingCompleted flag no longer opens the
 * current roadmap gates, and skipping row tests would hide that fixture gap. */
export async function completeCreatorSetup(page: Page): Promise<void> {
  const response = await page.request.get('/api/creator/onboarding-roadmap');
  expect(response.ok(), 'Load the authenticated creator setup checklist').toBe(true);
  const roadmap = await response.json() as {
    steps: Array<{ id: string; state?: string; skipped?: boolean }>;
  };
  expect(Array.isArray(roadmap.steps)).toBe(true);
  for (const step of roadmap.steps) {
    if (step.skipped || step.state === 'done') continue;
    const completed = await page.request.post(
      `/api/creator/onboarding-roadmap/steps/${encodeURIComponent(step.id)}/complete`,
      { data: {} },
    );
    expect(completed.ok(), `Complete creator setup step ${step.id}`).toBe(true);
  }
  const readback = await page.request.get('/api/creator/onboarding-roadmap');
  expect(readback.ok()).toBe(true);
  const updated = await readback.json() as typeof roadmap;
  expect(updated.steps.filter((step) => !step.skipped && step.state !== 'done')).toEqual([]);
}

/** Where a creator lands after sign-in. A creator whose roadmap is unfinished
 * (every fresh lane) is sent from /dashboard to /roadmap: server-side by
 * app/dashboard/layout.tsx (redirectIfCreatorNavLocked -> CREATOR_ROADMAP_PATH),
 * then client-side by AppLayout as /roadmap?from=%2Fdashboard. */
export const CREATOR_SIGNED_IN_URL = /\/(dashboard|roadmap)(?:[/?#]|$)/;

/** The invariant every spec that reuses the saved state needs: after setup,
 * /dashboard opens instead of bouncing to /roadmap. Without it a setup can
 * save a session that still bounces. */
export async function expectDashboardOpen(page: Page): Promise<void> {
  await page.goto('/dashboard');
  await expect(page, 'Creator setup must unlock /dashboard').toHaveURL(/\/dashboard(?:[?#]|$)/);
}
