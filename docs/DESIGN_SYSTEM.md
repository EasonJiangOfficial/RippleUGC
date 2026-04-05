# RippleUGC Design System

## Visual Style
Liquid glass / frosted-glass aesthetic. Translucent panels with backdrop blur, animated blue blob gradients on the body, soft blue accents. Premium and minimal feel.

## Dark Mode
Class-based (`darkMode: "class"`). Default: light. Toggle via ThemeProvider. All theming through CSS custom properties.

## Colors

### Light Mode
| Token | Value |
|---|---|
| --background | #f5f5f7 |
| --foreground | #1a1a1a |
| --blob-primary | #3b82f6 (blue-500) |
| --blob-secondary | #2563eb (blue-600) |
| --blob-accent | #0ea5e9 (sky-500) |
| --glass-bg | rgba(255,255,255,0.7) |
| --glass-border | rgba(0,0,0,0.08) |
| --glass-text | rgba(0,0,0,0.85) |
| --glass-text-muted | rgba(0,0,0,0.5) |
| --glass-text-dim | rgba(0,0,0,0.35) |

### Dark Mode
| Token | Value |
|---|---|
| --background | #09090b |
| --foreground | #fafafa |
| --blob-primary | #1e3a8a (blue-900) |
| --blob-secondary | #1d4ed8 (blue-700) |
| --blob-accent | #0ea5e9 (sky-500) |
| --glass-bg | rgba(255,255,255,0.05) |
| --glass-border | rgba(255,255,255,0.1) |
| --glass-text | rgba(255,255,255,0.9) |
| --glass-text-muted | rgba(255,255,255,0.5) |
| --glass-text-dim | rgba(255,255,255,0.4) |

### Accent Colors (Tailwind)
| Use | Color |
|---|---|
| Primary actions | blue-600 / blue-500 gradient |
| Success | emerald-500/20 bg, emerald-600 text |
| Warning | amber-500/20 bg, amber-600 text |
| Error/Danger | red-500/20 bg, red-600 text |
| Instagram | blue-400 / pink-500 |
| TikTok | current text color |

## Typography
- **Font:** Inter (via next/font/google)
- **Tailwind font-sans:** ['var(--font-inter)', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif']
- **Antialiased** on body

## Glass Effects

### .glass-panel (cards/surfaces)
```css
background: var(--glass-bg);
backdrop-filter: blur(24px);
border: 1px solid var(--glass-border);
box-shadow: inset 0 1px 1px var(--glass-highlight);
border-radius: 1rem;
```

### .glass-input
```css
background: var(--input-bg);
border: 1px solid var(--input-border);
backdrop-filter: blur(12px);
border-radius: 0.75rem;
```

### .glass-button (secondary)
```css
backdrop-filter: blur;
background: var(--glass-bg);
border: 1px solid var(--glass-border);
border-radius: 0.75rem;
```

## Border Radius
| Context | Value |
|---|---|
| Cards/panels | rounded-2xl (16px) |
| Buttons/inputs | rounded-xl (12px) |
| Badges | rounded-full |

## Button Variants
| Variant | Style |
|---|---|
| primary | blue-700→blue-500 gradient, white text, backdrop-blur-xl |
| secondary | glass-bg, themed text, glass border |
| ghost | transparent, themed-muted text, hover bg |
| danger | red-500/20 bg, red text, red border |

### Button Sizes
| Size | Classes |
|---|---|
| sm | h-9 px-4 text-sm |
| md | h-11 px-6 text-base |
| lg | h-14 px-8 text-lg |
| icon | h-11 w-11 |

## Badge Variants
| Variant | Style |
|---|---|
| default | bg-black/5 dark:bg-white/10, themed text |
| success | emerald-500/20 bg, emerald text |
| warning | amber-500/20 bg, amber text |
| error | red-500/20 bg, red text |
| glass | bg-black/5 dark:bg-white/5, backdrop-blur |

## Themed Utility Classes
| Class | Effect |
|---|---|
| .text-themed | var(--glass-text) |
| .text-themed-muted | var(--glass-text-muted) |
| .text-themed-dim | var(--glass-text-dim) |
| .bg-themed-hover | var(--glass-hover) on hover |
| .border-themed | var(--glass-border) |

## Animations
| Name | Duration | Use |
|---|---|---|
| animate-blob | 10s infinite | Background blobs |
| animate-slow-spin | 20s linear infinite | Decorative rotation |
| animate-scroll | 30s linear infinite | Logo marquee |

### Framer Motion Patterns
- **Card mount:** opacity 0→1, y 20→0, duration 0.5s, easeOut
- **Modal mount:** opacity 0→1, scale 0.95→1, y 20→0, spring bounce 0.3
- **Page transitions:** fadeUp (y 30→0), stagger 0.12s between children
- **Button press:** active:scale-95

## Shadows
| Use | Value |
|---|---|
| Glass highlight | inset 0 1px 1px var(--glass-highlight) |
| Primary button (light) | 0 4px 14px rgba(29,78,216,0.35) |
| Modal | shadow-2xl |
| Input focus | 0 0 0 1px var(--input-focus-border) |

## Icons
- **Library:** lucide-react
- **Sizes:** w-4 h-4 (inline), w-5 h-5 (card headers), w-6 h-6 (large)
- **Card header pattern:** icon in a p-2.5 rounded-xl div with platform-color/10 bg and border-themed

## Body Background
```css
radial-gradient(circle at 15% 50%, color-mix(in srgb, var(--blob-primary) 15%, transparent), transparent 30%)
radial-gradient(circle at 85% 30%, color-mix(in srgb, var(--blob-secondary) 15%, transparent), transparent 30%)
background-attachment: fixed;
```

## Source Files
- `tailwind.config.ts` — custom colors, fonts, animations
- `app/globals.css` — CSS variables, glass classes, themed utilities
- `components/ui/` — all UI primitives
