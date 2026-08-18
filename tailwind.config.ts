import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  // lib/spotlight.ts (useSpotlightTarget) computes its flash class name at
  // runtime (`reducedMotion ? "spotlight-ring-static" : "spotlight-flash"`)
  // and applies it via classList.add — never as a literal JSX className —
  // and lib/** isn't in `content` above, so Tailwind's scanner can never see
  // either string and silently purges both custom classes (app/globals.css)
  // from the production build otherwise. Caught via visual verification: the
  // hook added the class correctly, but the class had no styling at all.
  safelist: ["spotlight-flash", "spotlight-ring-static"],
  theme: {
  	extend: {
  		fontFamily: {
  			sans: [
  				'var(--font-inter)',
  				'Inter',
  				'ui-sans-serif',
  				'system-ui',
  				'sans-serif'
  			],
  			display: [
  				'var(--font-display)',
  				'Libre Caslon Display',
  				'Georgia',
  				'serif'
  			]
  		},
  		colors: {
  			background: 'var(--background)',
  			foreground: 'var(--foreground)',
  			surface: {
  				DEFAULT: 'var(--surface)',
  				secondary: 'var(--surface-secondary)',
  				hover: 'var(--surface-hover)'
  			},
  			glass: {
  				light: 'rgba(255, 255, 255, 0.05)',
  				border: 'rgba(255, 255, 255, 0.1)'
  			},
  			platform: {
  				instagram: 'var(--color-instagram)',
  				tiktok: 'var(--color-tiktok)',
  				'tiktok-accent': 'var(--color-tiktok-accent)'
  			},
  			semantic: {
  				primary: 'var(--color-primary)',
  				success: 'var(--color-success)',
  				warning: 'var(--color-warning)',
  				danger: 'var(--color-danger)'
  			},
  			card: {
  				DEFAULT: 'var(--card)',
  				foreground: 'var(--card-foreground)'
  			},
  			popover: {
  				DEFAULT: 'var(--popover)',
  				foreground: 'var(--popover-foreground)'
  			},
  			primary: {
  				DEFAULT: 'var(--primary)',
  				foreground: 'var(--primary-foreground)'
  			},
  			secondary: {
  				DEFAULT: 'var(--secondary)',
  				foreground: 'var(--secondary-foreground)'
  			},
  			muted: {
  				DEFAULT: 'var(--muted)',
  				foreground: 'var(--muted-foreground)'
  			},
  			accent: {
  				DEFAULT: 'var(--accent)',
  				foreground: 'var(--accent-foreground)'
  			},
  			destructive: {
  				DEFAULT: 'var(--destructive)',
  				foreground: 'var(--destructive-foreground)'
  			},
  			border: 'var(--border)',
  			input: 'var(--input)',
  			ring: 'var(--ring)',
  			link: 'var(--link)',
  			'loud-link': 'var(--loud-link)',
  			'accent-fill': 'var(--accent-fill)'
  		},
  		// Tailwind v3 preflight otherwise resolves every BARE `border`/`border-t`/
  		// `border-b`/etc. utility (no explicit color suffix) to its OWN
  		// hardcoded default (gray-200, #e5e7eb) rather than `theme.colors.border`
  		// above — `colors.border` only backs explicit utilities like
  		// `border-border`. Without this DEFAULT, shadcn's `Card`
  		// (`components/shadcn/card.tsx`: bare `border` class) and every other
  		// bare-`border` site render a bright near-white 1px line on dark
  		// `#18181b` cards even though `--border` is already the correctly
  		// themed `--glass-border` token (globals.css). Setting the DEFAULT here
  		// makes bare `border` resolve to that same themed token — subtle in
  		// dark, visually unchanged in light (light `--glass-border` is
  		// rgba(0,0,0,0.07), near-identical to gray-200 on a white background).
  		borderColor: {
  			DEFAULT: 'var(--border)'
  		},
  		// `divide-x`/`divide-y` (see the dashboard stat-strip's
  		// `divide-x divide-[var(--glass-border)]`) generate their OWN
  		// `border-color` under a `> * + *` selector from a SEPARATE
  		// `divideColor` theme key — it does not inherit `borderColor`. Mirror
  		// the same DEFAULT so a bare `divide-x`/`divide-y` (no explicit
  		// divide-color utility) can't hit the same gray-200 preflight default.
  		divideColor: {
  			DEFAULT: 'var(--border)'
  		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)'
  		},
  		animation: {
  			blob: 'blob 10s infinite',
  			'accordion-down': 'accordion-down 0.2s ease-out',
  			'accordion-up': 'accordion-up 0.2s ease-out'
  		},
  		keyframes: {
  			'accordion-down': {
  				from: {
  					height: '0'
  				},
  				to: {
  					height: 'var(--radix-accordion-content-height)'
  				}
  			},
  			'accordion-up': {
  				from: {
  					height: 'var(--radix-accordion-content-height)'
  				},
  				to: {
  					height: '0'
  				}
  			},
  			blob: {
  				'0%': {
  					transform: 'translate(0px, 0px) scale(1)'
  				},
  				'33%': {
  					transform: 'translate(30px, -50px) scale(1.1)'
  				},
  				'66%': {
  					transform: 'translate(-20px, 20px) scale(0.9)'
  				},
  				'100%': {
  					transform: 'translate(0px, 0px) scale(1)'
  				}
  			}
  		}
  	}
  },
  plugins: [require("tailwindcss-animate")],
};

export default config;
