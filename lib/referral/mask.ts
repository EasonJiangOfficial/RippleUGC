/**
 * Redact referred-user identity for creator-facing referral lists.
 */

export function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!user || !domain) return "***";
  const visibleLen = Math.min(2, Math.max(user.length - 1, 0));
  const visible = user.slice(0, visibleLen);
  const masked = "*".repeat(Math.max(1, user.length - visible.length));
  return `${visible}${masked}@${domain}`;
}

export function maskName(name: string | null | undefined): string | null {
  if (!name?.trim()) return null;
  const trimmed = name.trim();
  const parts = trimmed.split(/\s+/);
  return parts
    .map((part) => {
      if (part.length <= 1) return `${part[0] ?? "*"}*`;
      return `${part[0]}${"*".repeat(Math.max(1, part.length - 1))}`;
    })
    .join(" ");
}
