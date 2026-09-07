import type { AccountHomeUser } from "@/lib/account-home";
import { sessionIsEditor } from "@/lib/editor/session";
import { sessionIsVa } from "@/lib/va/session";
import { safeInternalPath } from "@/lib/safe-redirect";

/** Keep only an in-app destination, and never nest another login round trip. */
export function safeLoginDestination(raw: string | null | undefined): string {
  if (!raw) return "";
  const safe = safeInternalPath(raw, "/posts/create");
  let pathname = safe.split(/[?#]/, 1)[0];
  try { for (let i = 0; i < 3; i++) { const decoded = decodeURIComponent(pathname); if (decoded === pathname) break; pathname = decoded; } }
  catch { return "/posts/create"; }
  if (/^\/(?:login|auth\/continue|api\/auth)(?:\/|$)/i.test(pathname)) return "/posts/create";
  return safe;
}

export function loginContinuationHref(raw: string | null | undefined): string {
  const next = safeLoginDestination(raw);
  return next ? `/auth/continue?next=${encodeURIComponent(next)}` : "/auth/continue";
}

/** Staff/org logins keep their workspace; fresh server state is authoritative. */
export function isCreatorLoginCandidate(user: AccountHomeUser | undefined): boolean {
  return user?.role === "CREATOR" && !user.isCoachingAccount && !sessionIsEditor(user) && !sessionIsVa(user);
}
