/**
 * Small platform glyph for the marketplace surfaces. Maps a MarketplacePlatform
 * to its icon from components/ui/PlatformIcon, tinted via `currentColor` so the
 * caller controls color. Server-component safe (pure, no client hooks).
 */
import {
  TikTokIcon,
  InstagramIcon,
  FacebookIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import type { MarketplacePlatform } from "@/lib/marketplace/types";

const GLYPHS: Record<
  MarketplacePlatform,
  (props: { className?: string }) => React.JSX.Element
> = {
  TIKTOK: TikTokIcon,
  INSTAGRAM: InstagramIcon,
  YOUTUBE: YouTubeIcon,
  FACEBOOK: FacebookIcon,
};

export function PlatformGlyph({
  platform,
  className = "h-4 w-4",
}: {
  platform: MarketplacePlatform;
  className?: string;
}) {
  const Icon = GLYPHS[platform];
  if (!Icon) return null;
  return <Icon className={className} />;
}
