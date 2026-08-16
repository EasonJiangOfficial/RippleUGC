import type { Config } from "tailwindcss";
// ESM import, NOT `require`. This file is loaded through Node's
// loadESMFromCJS path, where `require` is not defined — the dev server died
// with "ReferenceError: require is not defined" at the plugins line.
import tailwindcssAnimate from "tailwindcss-animate";

const config: Config = {
  darkMode: "class",
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    // The visual harness's own rendering components. Not scanned before this
    // line existed, so any class used ONLY inside a harness component was
    // purged and the surface screenshotted unstyled — the harness silently
    // reporting a defect it had itself created. Dev-only either way: the
    // whole `/review/harness/*` tree `notFound()`s under NODE_ENV=production,
    // so this adds nothing to a deployed bundle beyond classes real app code
    // already uses.
    "./e2e/visual/harness-components/**/*.{js,ts,jsx,tsx}",
  ],
  // lib/spotlight.ts (useSpotlightTarget) computes its flash class name at
  // runtime (`reducedMotion ? "spotlight-ring-static" : "spotlight-flash"`)
  // and applies it via classList.add — never as a literal JSX className —
  // and lib/** isn't in `content` above, so Tailwind's scanner can never see
  // either string and silently purges both custom classes (app/globals.css)
  // from the production build otherwise. Caught via visual verification: the
  // hook added the class correctly, but the class had no styling at all.
  //
  // Same root cause, second instance: lib/editor/queue.ts's EDITOR_QUEUE_META
  // holds the editor-queue swatch colours, and app/api/editor/dashboard reads
  // them through a RUNTIME lookup (`EDITOR_QUEUE_META[state].colorClass`), so
  // neither class is ever a literal in a scanned file.
  //
  // These two are NOT currently missing from the bundle — but only by
  // accident, which is worse than missing, because it fails later and
  // silently. Verified in a live browser (probing computed backgroundColor):
  //   bg-slate-400  -> rgb(148,163,184)   emitted ONLY because a TEST fixture
  //                                       names it, app/api/editor/dashboard/
  //                                       __tests__/route.test.ts:99, which
  //                                       the ./app/**/*.ts glob happens to
  //                                       scan. Rewrite that assertion to
  //                                       reference EDITOR_QUEUE_META — the
  //                                       obvious cleanup — and the swatch
  //                                       loses its colour in production.
  //   bg-indigo-500 -> rgb(99,102,241)    emitted ONLY because one unrelated
  //                                       line in app/api/va/dashboard/route
  //                                       .ts uses the same hue.
  //
  // Safelisting makes both deterministic. Guarded by
  // __tests__/design/editor-queue-swatches-safelisted.test.ts, which fails if
  // a queue state is added without its colour being safelisted.
  safelist: [
    "spotlight-flash",
    "spotlight-ring-static",
    "bg-slate-400",
    "bg-indigo-500",
  ],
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
  			// V2.1 display is Inter, not a serif. "Inter Display" is
  			// approximated by the negative tracking baked into the
  			// display-*/heading-* fontSize entries below; --font-display stays
  			// FIRST so that when the real Inter Display files are added in
  			// app/layout.tsx this stack picks them up with no edit here (the
  			// metrics are compatible). The Libre Caslon serif it used to
  			// resolve to is on the V2 kill list — it read as a craft object,
  			// and the direction is a precision instrument.
  			display: [
  				'var(--font-display)',
  				'var(--font-inter)',
  				'Inter',
  				'ui-sans-serif',
  				'system-ui',
  				'sans-serif'
  			],
  			// The data voice: every number, date, handle, token, status label
  			// and figure readout. --font-geist-mono is not loaded yet (that is
  			// an app/layout.tsx change, outside this unit); until it is, the
  			// stack falls through to the platform mono, so `font-mono`'s 120
  			// existing call sites behave exactly as they do today and upgrade
  			// the moment the variable exists.
  			mono: [
  				'var(--font-geist-mono)',
  				'ui-monospace',
  				'SFMono-Regular',
  				'Menlo',
  				'monospace'
  			]
  		},
  		// ── Type scale (visual spec § Type) ──────────────────────────
  		// size / line-height / tracking / weight, so a single utility
  		// carries the whole style. Mono sizes are paired with tabular
  		// numerals by the existing `.nums` utility in globals.css.
  		fontSize: {
  			'display-1': ['clamp(56px, 9vw, 104px)', { lineHeight: '0.94', letterSpacing: '-0.035em', fontWeight: '660' }],
  			'display-2': ['clamp(34px, 4.5vw, 48px)', { lineHeight: '1.02', letterSpacing: '-0.03em', fontWeight: '650' }],
  			'heading-1': ['32px', { lineHeight: '1.1', letterSpacing: '-0.025em', fontWeight: '620' }],
  			'heading-2': ['24px', { lineHeight: '1.2', letterSpacing: '-0.02em', fontWeight: '620' }],
  			'heading-3': ['18px', { lineHeight: '1.3', letterSpacing: '-0.015em', fontWeight: '600' }],
  			body: ['14px', { lineHeight: '1.55' }],
  			'body-sm': ['13px', { lineHeight: '1.5' }],
  			'mono-data': ['12.5px', { lineHeight: '1.4' }],
  			// Interactive control labels (buttons, tabs, segmented filters, menu
  			// items). Sits BELOW body-sm on purpose: a control must never compete
  			// with the content it acts on. Sentence case, UI voice, no tracking —
  			// caps and the +8% tracking belong to `micro` labels only.
  			control: ['12px', { lineHeight: '1.4', letterSpacing: '0', fontWeight: '500' }],
  			micro: ['11px', { lineHeight: '1.4', letterSpacing: '0.08em', fontWeight: '500' }]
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
  			'loud-link': 'var(--loud-link)'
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
  		// ── Edge (visual spec § Space, edge, depth) ──────────────────
  		// "Radius: 0 everywhere; 2px only on elements < 24px tall (tags,
  		// checkboxes). No pills." Collapsing the whole named scale here is
  		// the ONLY place that rule can land without editing ~2,700 class
  		// literals, and reverting it is a four-line revert.
  		//
  		// `sm` is left out on purpose: Tailwind's default is already
  		// 0.125rem = 2px, exactly the small-element exception, so
  		// `rounded-sm` is the tag/checkbox radius with no override needed.
  		//
  		// `full` is ALSO left alone. It is a shape, not a step on the edge
  		// scale — its 633 call sites are overwhelmingly circles (avatars,
  		// 7px status dots, icon buttons). Squaring those is a per-component
  		// decision for the wave that owns them, and the spec's "no pills"
  		// targets stadium-shaped tags and buttons, which those units replace
  		// with the bordered 2px tag.
  		borderRadius: {
  			DEFAULT: 'var(--radius-sm)',
  			md: 'var(--radius)',
  			lg: 'var(--radius)',
  			xl: 'var(--radius)',
  			'2xl': 'var(--radius)',
  			'3xl': 'var(--radius)'
  		},
  		// ── Motion (visual spec § Motion) ────────────────────────────
  		// Two curves, three durations. Motion is an event, never an
  		// ambience. The values live in globals.css so CSS and utilities
  		// read the same source.
  		transitionTimingFunction: {
  			state: 'var(--ease-state)',
  			echo: 'var(--ease-echo)'
  		},
  		transitionDuration: {
  			state: 'var(--dur-state)',
  			reveal: 'var(--dur-reveal)',
  			echo: 'var(--dur-echo)'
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
  plugins: [tailwindcssAnimate],
};

export default config;
