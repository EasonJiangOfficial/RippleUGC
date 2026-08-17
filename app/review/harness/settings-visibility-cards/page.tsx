import { notFound } from "next/navigation";
import { SettingsVisibilityCards } from "@/e2e/visual/harness-components/SettingsVisibilityCards";

/**
 * Visual-verification harness — Settings -> "What people see", the REAL
 * AudienceVisibilityCard (Creators + Team members tabs) against a stubbed
 * transport, with the loaded and load-FAILED states side by side.
 *
 * The failed-load state is the whole point: it is where the silent
 * per-role visibility wipe lived, and it is unreachable in the real app.
 *
 * Gated out of production builds.
 */
export default function SettingsVisibilityCardsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <SettingsVisibilityCards />;
}
