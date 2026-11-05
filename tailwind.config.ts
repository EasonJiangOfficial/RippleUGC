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
  			// ⚠️ THIS COMMENT SAID THE OPPOSITE UNTIL 2026-09-03, AND IT WAS
  			// LOAD-BEARING WHILE IT WAS WRONG. It read "V2.1 display is Inter,
  			// not a serif" and put the serif on a "V2 kill list" — describing
  			// the Libre Caslon era, which ended when PP Editorial New landed.
  			// A builder reading it would have removed exactly the face
  			// DESIGN.md now requires.
  			//
  			// `font-display` IS THE SERIF ACCENT (PP Editorial New), and it is
  			// one of the four faces DESIGN.md § Type assigns a job to:
  			//   font-sans    Inter        — the ONE sans. Every heading, every
  			//                               body line, buttons, nav.
  			//   font-display Editorial New — ONE accent word inside a sans
  			//                               heading, a pull-quote, a large
  			//                               numeral. Never a whole line, never
  			//                               body copy, never under ~2rem.
  			//   font-pixel   Mondwest     — pixel moments at 16px and up only.
  			//                               Small eyebrows and labels are Inter.
  			//   font-mono    JetBrains    — technical strings ONLY: raw IDs,
  			//                               keys, code, keyboard shortcuts, file
  			//                               paths. Never metric values, timestamps,
  			//                               handles, labels or card stats; those
  			//                               are Inter, with numbers in `.nums`.
  			//
  			// The display SIZES (display-1 … heading-3 below) are a separate
  			// axis from the display FACE and are set in Inter; their negative
  			// tracking is what gives Inter its display cut. Naming the scale
  			// and the serif "display" is the confusion this note exists to
  			// stop: `text-display-1` is a SIZE, `font-display` is a FACE, and
  			// the hero uses both — sans at display-1, with `font-display
  			// italic` on the single word "10x".
  			display: [
  				'var(--font-display)',
  				'PP Editorial New',
  				'Georgia',
  				'serif'
  			],
  			// PP Mondwest, the pixel serif. Opt-in per element (`font-pixel`).
  			pixel: [
  				'var(--font-pixel)',
  				'PP Mondwest',
  				'monospace'
  			],
  			// Sloop Script Bold Two, the script accent. One word per heading
  			// (`font-script`), never body — see app/layout.tsx.
  			script: [
  				'var(--font-script)',
  				'Sloop Script Bold Two',
  				'cursive'
  			],
  			// Mono: technical strings only: raw IDs, keys, code, keyboard
  			// shortcuts, file paths. Never metric values, timestamps,
  			// handles, labels or card stats; those are Inter, with numbers
  			// in `.nums`. Owner, 2026-11-04: "This mono font just doesn't
  			// look good on this page for the cards." (full line in
  			// DESIGN.md § Type). Wired in app/layout.tsx; `--font-geist-mono`
  			// is aliased to the same face in app/globals.css for any inline
  			// style that still names it.
  			mono: [
  				'var(--font-mono)',
  				'ui-monospace',
  				'SFMono-Regular',
  				'Menlo',
  				'monospace'
  			]
  		},
  		// ── Type scale (visual spec § Type) ──────────────────────────
  		// size / line-height / tracking / weight, so a single utility
  		// carries the whole style. Figures that must align are paired
  		// with tabular numerals by the existing `.nums` utility in
  		// globals.css, in Inter (never `font-mono` for alignment).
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
  			micro: ['11px', { lineHeight: '1.4', letterSpacing: '0.08em', fontWeight: '500' }],

			// ── MERGED IN BY THE 2026-08-26 CATCH-UP MERGE ─────────────────────
			// These lived in a SECOND `fontSize:` key on this same object. A second
			// key does not extend the first, it REPLACES it — so every named role
			// above (text-display-1, text-heading-1 …) was silently dead and the
			// components using them fell back to Tailwind's defaults. The two sets
			// do not overlap, so one block holds both.
  		// Tailwind's default fontSize entries carry no tracking at all.
  		// Sizes are unchanged (changing them would reflow 654 components);
  		// what changes is the optical treatment — the tight negative
  		// tracking and low line-heights of spec §3, which only ever make a
  		// line narrower, so nothing can overflow because of this. The exact
  		// px roles from the spec live as named classes in app/globals.css
  		// (.text-display … .text-micro) for surfaces that want them.
  			xs: ['0.75rem', { lineHeight: '1.4', letterSpacing: '0' }],
  			sm: ['0.875rem', { lineHeight: '1.45', letterSpacing: '-0.006em' }],
  			base: ['1rem', { lineHeight: '1.5', letterSpacing: '0' }],
  			lg: ['1.125rem', { lineHeight: '1.45', letterSpacing: '-0.011em' }],
  			xl: ['1.25rem', { lineHeight: '1.33', letterSpacing: '-0.012em' }],
  			'2xl': ['1.5rem', { lineHeight: '1.33', letterSpacing: '-0.012em' }],
  			'3xl': ['1.875rem', { lineHeight: '1.2', letterSpacing: '-0.018em' }],
  			'4xl': ['2.25rem', { lineHeight: '1.1', letterSpacing: '-0.022em' }],
  			// 40px and up take Notion's tighter display tracking
  			// (NOTION-LAYER.md §5). 4xl is 36px and stays at -0.022em with
  			// everything below it: body and small text keep their tracking.
  			'5xl': ['3rem', { lineHeight: '1', letterSpacing: '-0.035em' }],
  			'6xl': ['3.75rem', { lineHeight: '1', letterSpacing: '-0.030em' }],
  			'7xl': ['4.5rem', { lineHeight: '1', letterSpacing: '-0.028em' }],
  			'8xl': ['4.5rem', { lineHeight: '1', letterSpacing: '-0.028em' }],
  			'9xl': ['4.5rem', { lineHeight: '1', letterSpacing: '-0.028em' }]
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
  		// The ENTIRE radius vocabulary is five values (spec §4, amended by
  		// docs/design/NOTION-LAYER.md "Radius"): cards 12 · buttons 8 ·
  		// inputs 8 · badges 4 · pills 9999. Clamping the scale
  		// here rather than editing call sites retunes every `rounded-*` in
  		// the app at once — `rounded-lg`/`rounded-md`/`rounded` (1442 uses)
  		// become the 8px control radius, `rounded-xl`/`2xl`/`3xl` (818) the
  		// 12px card radius, `rounded-sm` the 4px badge radius. No 16px+ on
  		// a card is then true by construction.
  		// USE THE ROLE NAMES BELOW IN NEW CODE. Nine numeric aliases for five
  		// real values is the whole reason radii drift: nothing about `lg` vs
  		// `xl` tells you one is a CONTROL and the other a CARD, so a card
  		// picks up 8px and an icon box picks up 12px and both look plausible
  		// in review. `rounded-card` / `rounded-control` / `rounded-badge` /
  		// `rounded-pill` name the ROLE, so the wrong one reads as wrong.
  		// The numeric aliases below are LEGACY: ~2200 existing call sites use
  		// them correctly and they are not going away, so they keep their
  		// current mappings. Guarded by __tests__/design/radius-roles.test.ts.
  		borderRadius: {
  			none: '0px',
  			card: 'var(--radius-card)',
  			control: 'var(--radius-control)',
  			badge: 'var(--radius-badge)',
  			pill: 'var(--radius-pill)',
  			// Legacy numeric aliases — prefer the role names above.
  			sm: 'var(--radius-badge)',
  			DEFAULT: 'var(--radius-control)',
  			md: 'var(--radius-control)',
  			lg: 'var(--radius)',
  			xl: 'var(--radius-card)',
  			'2xl': 'var(--radius-card)',
  			'3xl': 'var(--radius-card)',
  			full: 'var(--radius-pill)'
  		},
  		// "Nothing above weight 590" (spec §3), amended by
  		// docs/design/NOTION-LAYER.md §5 to allow 700 at DISPLAY SIZES ONLY
  		// (40px and up). This cap stays exactly where it was, and it is what
  		// makes that size condition enforceable rather than a convention:
  		// 700 lives only as a literal inside the .text-display /
  		// .text-hero / .text-heading-1 classes in app/globals.css, which
  		// carry their own font-size. So no weight UTILITY can put 700 on
  		// small text however it is combined. Raising this scale to 700
  		// would break that; to make a heading heavier, use a display class.
  		// Inter is loaded as a VARIABLE font (app/layout.tsx passes no
  		// `weight`), so 510/538/590 render as real weights, not synthesised.
  		fontWeight: {
  			thin: '400',
  			extralight: '400',
  			light: '400',
  			normal: '400',
  			medium: '510',
  			semibold: '538',
  			bold: '590',
  			extrabold: '590',
  			black: '590'
  		},
  		// DEFAULT is the whole point, not `state`.
  		//
  		// The redesign added `duration-state`/`ease-state` as opt-in utilities
  		// and then had to be typed onto every control by hand. It wasn't:
  		// a live census of /dashboard, /campaigns, the planner and /editing
  		// found 272 reachable controls still running Tailwind's stock 150ms
  		// cubic-bezier(.4,0,.2,1) against 116 on the contract's 200ms ease —
  		// 239 of them in the planner alone, five class strings repeated across
  		// 57 rows. Every one of those is a bare `transition-colors` /
  		// `transition-opacity` / `transition-all`, i.e. the DEFAULT.
  		//
  		// So move the default instead of chasing call sites. Overriding
  		// DEFAULT makes every undurated `transition-*` in the app the contract
  		// automatically, and — because the value is the token, not a number —
  		// it also drags them all into `prefers-reduced-motion`, where
  		// app/globals.css already zeroes --duration-state. Opting OUT is still
  		// possible per element (`duration-75`), which is the right direction
  		// for a default to fail in.
  		transitionDuration: {
  			DEFAULT: 'var(--duration-state)',
  			state: 'var(--duration-state)'
  		},
  		transitionTimingFunction: {
  			DEFAULT: 'var(--ease-state)',
  			state: 'var(--ease-state)'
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
