/**
 * Map a settled publish outcome to the creativePhase the worker/retry path
 * should write. Full publish → POSTED; partial → ERROR; failures unchanged.
 */
import type { CreativePhase } from "./creative-phase";

export function creativePhaseForPublishOutcome(
  finalStatus: string,
): CreativePhase | undefined {
  if (finalStatus === "PUBLISHED") return "POSTED";
  if (finalStatus === "PARTIALLY_PUBLISHED") return "ERROR";
  return undefined;
}
