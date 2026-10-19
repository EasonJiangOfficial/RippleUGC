import { safeSwelloPostUrl } from "./status-sync";

/** Public native identity only; provider operation IDs are never native IDs. */
export function swelloNativePostIdentity(raw: string | null, platform: string): string | null {
  // Never SNAPCHAT (D9): no Spotlight URL or stats exist yet, so no views or
  // earnings import. metrics-sync/-read, platform-post-link and
  // boosted-metrics-origin keep the same three-platform list.
  if (!["INSTAGRAM", "TIKTOK", "YOUTUBE"].includes(platform)) return null;
  const safe = safeSwelloPostUrl(raw, platform.toLowerCase());
  if (!safe) return null;
  const url = new URL(safe);
  return platform === "TIKTOK" ? url.pathname.split("/")[3]
    : platform === "YOUTUBE" && url.pathname === "/watch" ? url.searchParams.get("v")
    : url.pathname.split("/")[2];
}

export function swelloNativePostUrlAliases(raw: string | null, platform: string): string[] {
  const id = swelloNativePostIdentity(raw, platform);
  if (!id) return [];
  if (platform === "INSTAGRAM") return ["instagram.com", "www.instagram.com"].flatMap(host => ["p", "reel", "tv"].flatMap(kind => [`https://${host}/${kind}/${id}`, `https://${host}/${kind}/${id}/`]));
  if (platform === "YOUTUBE") return ["youtube.com", "www.youtube.com"].flatMap(host => [`https://${host}/watch?v=${id}`, `https://${host}/shorts/${id}`, `https://${host}/shorts/${id}/`]);
  const handle = new URL(raw!).pathname.split("/")[1];
  return ["tiktok.com", "www.tiktok.com"].flatMap(host => [`https://${host}/${handle}/video/${id}`, `https://${host}/${handle}/video/${id}/`]);
}
