import { VA_MAX_CREATORS } from "@/lib/va/auth";

/**
 * Sum of remaining VA creator slots platform-wide.
 * Each VA contributes max(0, cap − assignmentCount), including VAs with zero assignments.
 */
export function computeVaCapacityRemaining(
  vaUserIds: readonly string[],
  assignmentCountsByVa: ReadonlyMap<string, number>,
  maxPerVa: number = VA_MAX_CREATORS,
): number {
  let total = 0;
  for (const vaUserId of vaUserIds) {
    const count = assignmentCountsByVa.get(vaUserId) ?? 0;
    total += Math.max(0, maxPerVa - count);
  }
  return total;
}

/** Group assignment rows into per-VA counts. */
export function countAssignmentsByVa(
  assignments: readonly { vaUserId: string }[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const a of assignments) {
    map.set(a.vaUserId, (map.get(a.vaUserId) ?? 0) + 1);
  }
  return map;
}
