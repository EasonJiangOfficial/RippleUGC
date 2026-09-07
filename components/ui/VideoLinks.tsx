"use client";

const InstagramIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
    <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
    <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
  </svg>
);

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

interface Target {
  platformPostId?: string | null;
  connectedAccount: {
    platform: string;
    username: string;
  };
}

interface VideoLinksProps {
  /** Video filename */
  filename?: string;
  /** Post targets with platform post IDs */
  targets?: Target[];
  /** Size of icons */
  size?: "sm" | "md";
}

function buildInstagramUrl(postId: string): string {
  return `https://www.instagram.com/p/${postId}/`;
}

function buildTikTokUrl(username: string, postId: string): string {
  return `https://www.tiktok.com/@${username}/video/${postId}`;
}

export function VideoLinks({ filename, targets = [], size = "sm" }: VideoLinksProps) {
  const iconSize = size === "sm" ? "w-3.5 h-3.5" : "w-4 h-4";

  const igTarget = targets.find(
    (t) => t.connectedAccount.platform.toLowerCase() === "instagram" && t.platformPostId
  );
  const ttTarget = targets.find(
    (t) => t.connectedAccount.platform.toLowerCase() === "tiktok" && t.platformPostId
  );

  const hasAny = igTarget || ttTarget;
  if (!hasAny) return null;

  return (
    <div className="flex items-center gap-1.5">
      {igTarget && (
        <a
          href={buildInstagramUrl(igTarget.platformPostId!)}
          target="_blank"
          rel="noopener noreferrer"
          title="Open on Instagram"
          className="p-1 rounded-md hover:bg-black/5 dark:hover:bg-white/5 transition-colors text-themed-dim hover:text-[var(--link)]"
        >
          <InstagramIcon className={iconSize} />
        </a>
      )}
      {ttTarget && (
        <a
          href={buildTikTokUrl(ttTarget.connectedAccount.username, ttTarget.platformPostId!)}
          target="_blank"
          rel="noopener noreferrer"
          title="Open on TikTok"
          className="p-1 rounded-md hover:bg-black/5 dark:hover:bg-white/5 transition-colors text-themed-dim hover:text-themed"
        >
          <TikTokIcon className={iconSize} />
        </a>
      )}
    </div>
  );
}
