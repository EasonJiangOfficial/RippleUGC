interface PlatformIconProps {
  className?: string;
}

export function TikTokIcon({ className }: PlatformIconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 448 512"
      xmlns="http://www.w3.org/2000/svg"
      fill="currentColor"
    >
      <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
    </svg>
  );
}

export function InstagramIcon({ className }: PlatformIconProps) {
  // Re-export lucide Instagram for consistency
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
    </svg>
  );
}

export function FacebookIcon({ className }: PlatformIconProps) {
  // Official Facebook "f" glyph (circle mark) in currentColor so callers
  // control the tint (brand blue #1877F2 where a fixed color is wanted),
  // matching IG/TikTok rendering size via the `className` prop.
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.09 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.7 4.53-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.09 24 18.1 24 12.07z" />
    </svg>
  );
}

export function DiscordIcon({ className }: PlatformIconProps) {
  // Official Discord "Clyde" mark in currentColor so callers control the
  // tint/opacity, matching the other platform icons' rendering pattern.
  return (
    <svg
      className={className}
      viewBox="0 0 127.14 96.36"
      xmlns="http://www.w3.org/2000/svg"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M107.7,8.07A105.15,105.15,0,0,0,81.47,0a72.06,72.06,0,0,0-3.36,6.83A97.68,97.68,0,0,0,49,6.83,72.37,72.37,0,0,0,45.64,0,105.89,105.89,0,0,0,19.39,8.09C2.79,32.65-1.71,56.6.54,80.21h0A105.73,105.73,0,0,0,32.71,96.36,77.7,77.7,0,0,0,39.6,85.25a68.42,68.42,0,0,1-10.85-5.18c.91-.66,1.8-1.34,2.66-2a75.57,75.57,0,0,0,64.32,0c.87.71,1.76,1.39,2.66,2a68.68,68.68,0,0,1-10.87,5.19,77,77,0,0,0,6.89,11.1A105.25,105.25,0,0,0,126.6,80.22h0C129.24,52.84,122.09,29.11,107.7,8.07ZM42.45,65.69C36.18,65.69,31,60,31,53s5-12.74,11.43-12.74S54,46,53.89,53,48.84,65.69,42.45,65.69Zm42.24,0C78.41,65.69,73.25,60,73.25,53s5-12.74,11.44-12.74S96.23,46,96.12,53,91.08,65.69,84.69,65.69Z" />
    </svg>
  );
}

export function YouTubeIcon({ className }: PlatformIconProps) {
  // Official YouTube glyph: red rounded rectangle (#FF0000) with white play triangle.
  // Uses fixed brand colors (not currentColor) so the badge always renders correctly
  // on any background, matching IG/TikTok rendering size via the `className` prop.
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        fill="#FF0000"
        d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.016 3.016 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.016 3.016 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814z"
      />
      <path fill="#FFFFFF" d="M9.546 15.568V8.432L15.818 12l-6.272 3.568z" />
    </svg>
  );
}

export function SnapchatIcon({ className }: PlatformIconProps) {
  // Snapchat ghost silhouette. currentColor, like TikTok, so callers tint it.
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12 2.5c-3.1 0-5.4 2.4-5.4 5.6v2.3c-.4.2-.9.1-1.4-.1-.5-.2-1 .2-.9.7.1.6 1 .9 1.9 1.2.2.1.3.3.2.5-.6 1.5-1.9 2.9-3.6 3.4-.3.1-.4.4-.2.7.4.6 1.6.9 2.6 1 .2.4.2 1 .6 1.2.5.2 1.3-.2 2.4 0 1 .2 1.8 1.5 3.8 1.5s2.8-1.3 3.8-1.5c1.1-.2 1.9.2 2.4 0 .4-.2.4-.8.6-1.2 1-.1 2.2-.4 2.6-1 .2-.3.1-.6-.2-.7-1.7-.5-3-1.9-3.6-3.4-.1-.2 0-.4.2-.5.9-.3 1.8-.6 1.9-1.2.1-.5-.4-.9-.9-.7-.5.2-1 .3-1.4.1V8.1c0-3.2-2.3-5.6-5.4-5.6z" />
    </svg>
  );
}
