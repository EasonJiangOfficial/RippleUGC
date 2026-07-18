/**
 * Client-safe type for dashboard-blocks visibility (no Prisma / server
 * deps) — mirrors the onboarding-roadmap-shared.ts split so client
 * components (components/creator/useDashboardBlockVisibility.ts) never pull
 * lib/prisma into the browser bundle via a same-file `import type`. The
 * actual resolution logic lives in the server-only
 * lib/creator/dashboard-block-visibility.ts, which re-exports this type.
 */
export interface DashboardBlockVisibility {
  roadmap: boolean;
  todos: boolean;
}
