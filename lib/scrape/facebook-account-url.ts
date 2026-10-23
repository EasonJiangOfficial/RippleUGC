const HANDLE = /^[A-Za-z0-9._-]{1,80}$/;
const RESERVED_ACCOUNT_PATHS = new Set(["profile.php", "reel", "reels", "posts", "videos", "watch", "photo", "groups", "events", "marketplace"]);

/** Account URLs only. Fixed Facebook hosts prevent this admin field becoming an SSRF input. */
export function normalizeFacebookAccountUrl(input: string): string {
  try {
    if (input.length > 500) throw new Error("length");
    const url = new URL(input.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port || !/^(www\.|m\.)?facebook\.com$/i.test(url.hostname)) {
      throw new Error("host");
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length === 1 && parts[0].toLowerCase() === "profile.php") {
      const id = url.searchParams.get("id");
      if (id && HANDLE.test(id)) return `https://www.facebook.com/profile.php?id=${encodeURIComponent(id)}`;
    }
    if (parts.length === 1 && HANDLE.test(parts[0]) && !RESERVED_ACCOUNT_PATHS.has(parts[0].toLowerCase())) {
      return `https://www.facebook.com/${parts[0]}`;
    }
  } catch {
    // One stable refusal for malformed URLs and unsupported Facebook paths.
  }
  throw new Error("Enter a Facebook Page or public-profile URL.");
}

export function facebookResolverUrl(handleOrUrl: string): string {
  return HANDLE.test(handleOrUrl) ? `https://facebook.com/${handleOrUrl}` : normalizeFacebookAccountUrl(handleOrUrl);
}
