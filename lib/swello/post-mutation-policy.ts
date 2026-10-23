/** Planner fields do not authorize a send, cancellation, media change or editor job. */
const PLANNER_FIELDS = new Set(["script", "sortOrder", "creativePhase", "manualPostUrls"]);
export function isSwelloRemoteEdit(body: Record<string, unknown>): boolean {
  const keys = Object.keys(body).filter(key => body[key] !== undefined);
  return keys.length > 0 && keys.every(key => ["description", "hashtags", "scheduledAt"].includes(key)) && body.scheduledAt !== null;
}
export function isPlannerOnlyPostMutation(body: Record<string, unknown>): boolean {
  return Object.entries(body).every(([key, value]) => value === undefined || PLANNER_FIELDS.has(key));
}
export class PostTransportOwnedError extends Error {
  constructor() { super("This post is managed by its publishing provider. Reload before changing its schedule or media."); }
}
export const POST_TRANSPORT_OWNED_CODE = "POST_TRANSPORT_OWNED";
