/** Explicit admin selection; a public handle alone cannot identify Page vs profile. */
export type FacebookResourceKind = "PAGE" | "PROFILE";
export function facebookResourceKind(value: unknown): FacebookResourceKind {
  if (value === null || value === undefined) return "PAGE";
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Facebook resource state");
  const kind = (value as Record<string, unknown>).resourceKind;
  if (kind === undefined || kind === "PAGE") return "PAGE";
  if (kind === "PROFILE") return "PROFILE";
  throw new Error("Invalid Facebook resource kind");
}
export function facebookResourceSelection(kind: FacebookResourceKind) { return { v: 0, resourceKind: kind } as const; }
