import { DiscordIcon } from "@/components/ui/PlatformIcon";

const DISCORD_INVITE_URL = "https://discord.gg/KCC4QztBh";

/**
 * Join Discord — a general community invite pinned directly above the
 * account/profile footer. Shown for every role and org kind (brand,
 * community, creator) since it is a shared community invite, not
 * plan/role-gated content. Purple → indigo gradient card with a large,
 * faded Discord mark clipped on the right (matches the sidebar's other
 * footer CTA cards for spacing/rounding).
 */
export function JoinDiscordCard() {
  return (
    <div className="mx-4 mb-3">
      <a
        href={DISCORD_INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Join our Discord community"
        className="group relative flex h-14 items-center overflow-hidden rounded-xl bg-gradient-to-br from-[#5865F2] to-[#4338CA] px-3.5 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:brightness-110 hover:shadow-md active:translate-y-0 active:scale-[0.98]"
      >
        <DiscordIcon
          className="pointer-events-none absolute -right-4 top-1/2 h-20 w-20 -translate-y-1/2 text-white opacity-[0.14] transition-opacity duration-150 group-hover:opacity-[0.2]"
        />
        <div className="relative z-10 flex items-center gap-2">
          <DiscordIcon className="h-4 w-4 shrink-0 text-white" />
          <span className="text-xs font-bold text-white">Join Discord</span>
        </div>
      </a>
    </div>
  );
}
