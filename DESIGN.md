# RippleUGC — design system notes

The parts of the visual language that are rulings, not derivable from code.
Tokens live in `app/globals.css` and `tailwind.config.ts`; this file says how
to use them. Extend it when the owner rules; do not restate what the tokens
already encode.

## Type — four faces, four jobs (owner ruling, 2026-09-03)

> *"im using hella fonts ... choose which fonts should be used vs not, serif
> vs non serif contrast and pixelated text sometimes, for sans serif there
> shouldnt be multiple different fonts"*

| Role | Face | Tailwind | Where it goes | Where it never goes |
|---|---|---|---|---|
| **Sans — the ONE sans** | Inter (`--font-inter`) | `font-sans` (default) | Every heading, every body line, buttons, nav, the word stack, card titles | — |
| **Serif accent** | PP Editorial New (`--font-display`) | `font-display` | One accent word inside a sans heading (the hero's italic *10x*), an editorial pull-quote, a large numeral | Body copy, labels, buttons, anything under ~2rem |
| **Pixel accent** | PP Mondwest (`--font-pixel`) | `font-pixel` | Pixel moments at **16px and up**, where the pixel grid is visible: the ribbon's "used by creators at:", a large tag or stamp, a statement label | Anything under 16px (the pixels vanish and it reads as an odd serif — owner, 2026-09-03, on an 11px card eyebrow: *"what is this weird serif font placement"*), headings, body |
| **Mono** | JetBrains Mono (`--font-mono`) | `font-mono` | Technical strings only: raw IDs, keys, code, keyboard shortcuts, file paths | Metric values, timestamps, handles, labels or card stats (those are Inter, with numbers in `.nums`), marketing copy, headings |

Rules that follow:

- **No second sans, ever.** Helvetica Now and Anton were tried on 2026-09-03
  and removed; Inter carries every weight we need (400 body, 600 UI, 700–800
  display with tight tracking). If a reference site's sans looks "better", the
  answer is weight, size and tracking in Inter, not another family.
- **Contrast is sans vs serif, not sans vs sans.** Put the serif on one word,
  not the whole line; the sans around it is what makes the serif read.
- **Pixel is a spice.** One `font-pixel` element per viewport is plenty; two
  is a theme; three is noise. **Small eyebrows and kickers are Inter**:
  uppercase, 11px, tracked (`font-semibold uppercase tracking-[0.14em]`),
  muted token colour.
- **Mono is for strings a person copies or compares character by character**
  (owner, 2026-11-04, on the community creators roster cards, where @handles,
  video counts, views and averages and the "SORT BY" label were all mono):
  *"For the UI, I'm not really sure why, but there's this weird mono font in some of the places. Look at the design doc and standardize the fonts when they are used throughout the UI elements. This mono font just doesn't look good on this page for the cards."*
  Technical strings only: raw IDs, keys, code, keyboard shortcuts, file paths.
  Never metric values, timestamps, handles, labels or card stats; those are
  Inter, with numbers in `.nums` (tabular lining numerals). Never use
  `font-mono` to make digits line up: that is what `.nums` is for. A small
  caps label that was mono becomes the Inter eyebrow above. Chart axis ticks
  and tooltips inherit Inter with tabular numerals (on a recharts tick, put
  `fontVariantNumeric` under `style`: recharts drops non-SVG tick props).
  If in doubt, Inter.
- **Weights:** Inter 400 / 600 / 800; Editorial New Regular + Italic (200 and
  800 are loaded for emergencies); Mondwest Regular only.

### Licensing

The three accent faces (`lib/fonts/pp/`) are Pangram Pangram (Editorial New,
Mondwest) and Monotype (Helvetica Now) products. Files downloaded from
"free font" sites carry **personal-use-only** terms and must not ship on the
public site. Editorial New and Mondwest need a Pangram Pangram web licence
before launch; Helvetica Now is not used. `app/layout.tsx` documents which
file is which.

## Colour — the landing's two grounds

- `--landing-blue` (`#002FA7`, International Klein Blue) is the landing page's
  one statement colour: the word-stack panel, the flood, the ribbon ground,
  the checkerboard. Define it once (in `app/globals.css`); every landing
  section reads the token.
- White is the other ground. Landing sections are either white or Klein blue;
  transitions between them are motion (flood, checkerboard, tide), never a
  third colour.
- Product UI keeps the token palette in `app/globals.css`; `__tests__/design/
  no-hardcoded-palette.test.ts` enforces that raw Tailwind palette classes stay
  out.

## Motion — the landing's rules

- Every landing transition is **scroll-driven and reversible**: a pure map of
  scroll position, spring-smoothed once at the source, never a timed animation
  layered on top.
- Pinned frames hand off **on the same pixel**: the next section overlaps the
  previous section's plain tail by one pinned frame (`margin-top:
  calc(var(--nav-height) - 100svh)`) and paints only once pinned, so nothing
  translates at a boundary except the thing that is meant to move.
- `transform` and `opacity` only; `will-change` only while moving.
- `prefers-reduced-motion`: static final frames or a plain crossfade; never
  zero-duration versions of the motion.

## Nav — one glass pill (owner ruling, 2026-09-03)

> *"make the NAVBAR actually like a glass morphism translucent thing that's
> like a round-ish shape, like a big round glass morphism pill"*

- The landing nav is a floating, centred, fully rounded pill 12px off the top,
  `--landing-max` wide at most, `--nav-height` (56px) tall. Sections still pin
  at `--nav-height`; the pill floats over the pinned frame's top 12px.
- Glass = four declarations in `.landing-nav` (app/globals.css): a translucent
  fill, `backdrop-filter: blur(18px) saturate(160%)`, a 1px inner white
  hairline, a soft lifted shadow. Two tints only: light frost with dark ink
  everywhere, dark frost with white ink over the hero (`data-at-top`, set by an
  IntersectionObserver on the hero — never a scroll listener).
- Over Klein blue the frost tints periwinkle; that is what glass does and is
  accepted. Links stay legible because they are full `--landing-ink` at 0.78
  opacity (≈6.3:1 on the tint, ≈9.4:1 on white), never the muted grey token.
- `prefers-reduced-transparency: reduce` → opaque white / opaque navy plates.
- The mobile sheet shares the same class and only changes its radius.

## Script accent (owner ruling, 2026-09-03)

Sloop Script Bold Two (`--font-script`, `font-script`) is the fourth accent
face: ONE word inside a sans statement, painted `--landing-blue` — the hero
statement's *filming* (*"the word 'film' should be blue and should be in the
Sloop BD font"*). Never body, never labels, never two words in one line.
Licensing: the file came from the owner's machine (`lib/fonts/sloop/`); confirm
a web licence before it ships on the public site, as with the PP faces.

## The 3D phone (owner ruling, 2026-09-03)

- One real model, one canvas: `components/landing/Phone3D.tsx` renders the
  phone in three.js in a single fixed full-viewport canvas (z-40) and drives it
  from `scrollY` alone — sticker → word-stack scene → ribbon axis → out of the
  bottom. The DOM scene phones (`WordStackScenes.tsx`) are stills of the same
  object (`public/landing/devices/phone-frame.png`, rendered front-on from the
  model) so the hand-offs swap like for like.
- **Model and licence.** *iPhone Air* by **rtql8d** on Sketchfab, **CC BY 4.0**
  — https://sketchfab.com/3d-models/iphone-air-66dd43c1660d430593a31652bd265531
  — shipped unpacked as `public/landing/devices/iphone-air/model.gltf` + bin + textures — the CSP refuses the blob: URLs a .glb’s embedded textures need (Draco; the decoder is in
  `public/landing/devices/draco/`). The GLB's `asset.extras` carry the
  author/licence/source; keep them. The attribution line lives in the landing
  footer. Owner: *"Use this file… It's the iPhone Air. I'm switching to that
  instead of the 15."*
- The screen is ours: a rounded plane over the model's front glass carrying
  the drawn reels (swiping, spring-smoothed) or, once the owner's recording
  lands at `public/landing/devices/phone-screen.mp4`, a scroll-scrubbed video.

## The water story (owner ruling, 2026-09-04)

> *"Ripple itself is named after water so this effect should trigger a
> staggered effect to make it look like waves."* · *"the transition of the
> squares coming in staggered could be kind of interpreted as going into the
> water… the person scrolling can be like, 'Yo this is me going into the
> water.'"* · *"put the cursor as if the whole white section is basically under
> water."* · *"these particles are like fish underwater and it's also a
> callback to the hero section."*

The landing page is a descent into water, top to bottom — the plunge happens
ONCE, at the word stack; everything after it is deeper water (owner,
2026-09-04: *"if we're going deeper in the water with the ribbon, what does
the checker thing mean? … it could be just like currents in the water and
then the fish"*):

1. **Hero** — the surface, seen from above: thumbnails under a blue film the
   pointer disturbs (the height-field wave sim in `WaterRiverCanvas`).
2. **Statement** — the shore: white ground, the contour lines are waterlines,
   the phone sticker is what is about to go in.
3. **Word stack** — the plunge: the blue wave sweeping in from the right is the
   water taking the screen as the phone goes under; the exit flood is full
   submersion.
4. **Ribbon** — sinking: the band is a current wrapping the phone as it drifts
   down and out of frame. The water darkens with depth (owner, 2026-09-04:
   *"as you scroll down it gets darker as if you're going deeper and deeper
   into the sea"*): the frame mixes `--landing-blue` into `--landing-deep`
   (#00216F, kept lighter than the seabed's `--loud`) along the track, and the
   checkerboard begins on that deep blue so the hand-off is one colour. The
   light comes from above (owner, same day, on the flat ground behind the 3D
   phone — *"the phone in the ribbon looks 3D but the background is a
   completely flat color"* — choosing *"option 1"*): soft shafts from the top
   that shorten and dim with depth, slow caustics, motes and bubbles that
   sink past you as you scroll, and a soft vignette that lights the phone's
   pocket, all painted inside the ribbon's own WebGL pass (no new context)
   and faded out at both ends so the seams to the word stack and the
   checkerboard stay flat.
5. **Checkerboard** — currents at depth, NOT a second surface: the rippling
   flip fronts are currents moving through the water; the tiles carry the wave
   mark (the currents' shape) and calm to white as the water goes still.
6. **Feature cards, Hall of Fame** — the still deep: white because the water
   has cleared; the pointer moving through it makes ripples (the hero's sim,
   shaded on white); the Hall of Fame particles are fish (body, tail wag,
   triangle fins) forming the creators' portraits.
7. **Pricing, footer** — the floor. The footer is the one place the page
   leaves its two grounds: dark navy (`--loud`, #02093a — the seabed's rock;
   owner, 2026-09-04: *"I want the footer to signify rock, like the bottom of
   the ocean"*), with the one-colour logo half-sunk at its bottom edge.

Rules that follow: every transition is a water motion (flood, ripple, calm),
never a fade or a slide; the wave mark is the only ornament; anything new on
the page should answer "where is this in the water?" before it is built.

**The typeform is the floor: the still deep before the price (owner ruling,
2026-09-04, on the first build: *"the animations right now look amateur"*).**
One move per Next, and every part of the stage is a beat of it: a drop in the
next ground's colour lands on the answer that was chosen, and where it lands
one ring expands until it covers the stage and IS the next ground — Klein, the
seabed's navy, a pale shallows blue, white — so the colour change and the
ripple are one event and the colour can never arrive late. The outgoing
question holds under the falling drop, then sinks a few pixels and dissolves
under the ring's edge in the ink it had; the incoming one surfaces from below
once the outgoing is gone, headline, hint, chips, on an 80ms stagger, with the
step numeral on the headline's beat; three fainter crests trail the ring, then
the water is still. Back drains the same ring into the button. The whole move
is 800ms, never awaited, one ease (quick start, long settle), transform and
opacity only, and under reduced motion it is a clean cut with ground and ink
switching in one frame.

**The interludes (owner ruling, 2026-09-04).** Three times inside the plunge
the visitor is held under: *"a dark overlay that starts from the bottom going
up till the entire screen is kind of dark, with the paragraph in white text
over it… The overlay goes down like the wave, like water draining… obviously
the footage pauses when this overlay thing starts."* After inspo's cross-out,
after editing's, after warm-up's, the frame fills from the floor with the
seabed's navy (`--loud` at 0.92, the one non-blue non-white ground, borrowed
from the footer because it is the same water seen from below), rising on the
flood's own crest turned horizontal; the words on the blue panel are what it
covers, the phone's recording holds its frame, a paragraph in the owner's
voice comes up 12px and fades in, is read, fades out first, then the water
drains and the footage plays on from the frame it stopped on. Each is its own
120svh of scroll, inserted (`WORD_STACK_INTERLUDES`), so the words' 400svh and
the exit's 340svh, and both hand-offs, are untouched. Reduced motion: the three
paragraphs as still navy panels, no rise, no drain.

**The still deep is not empty water (owner ruling, 2026-09-04).** *"On the
white sections, I feel like it's like too boring right now… on some websites,
for example, Firecrawl, there are lines intersecting each other in the
background. I want that but I want the lines to be wiggly."* · *"Put the cursor
as if the whole white section is basically under water."* So the feature cards
and the Hall of Fame share ONE ground — `components/landing/UnderwaterGrid.tsx`
wraps both — carrying a Firecrawl-style guideline grid: hairlines of
`--landing-blue` at 13% on a 108px cell with a dot at every crossing, and every
line bent twice. Once statically, by a two-octave wobble a few pixels deep that
drifts over about a minute, so nothing on the page is ruler-straight at depth;
and once by the pointer, whose drag runs the HERO's height-field sim (the same
`stepWaveField`, the same cell, damping, sponge and finger gain, mirrored in
`underwater-grid-math.ts` and guarded against drift) and displaces the grid by
its gradient — the ruling bends outward in rings exactly as the hero's
thumbnails do. The grid is a distance field in the fragment shader, so there is
no line geometry to bend; on a white ground a crest cannot be drawn brighter
than the paper, so the caustic is carried as ink GAINED on the crest rather
than light added. Rules that follow: the wrapper owns the white (its two
sections hand their background back to it, which is why the canvas is visible
at all) and it may never set `overflow`, `isolate` or `transform` — all three
kill the feature cards' sticky stage. No WebGL2, or reduced motion, and the
water is simply absent: plain white, or the static wiggly grid with no ripples.

**The interludes are on the phone (owner ruling, 2026-09-04).** The first
version put the dark water over the whole viewport and the owner rejected the
placement outright: *"this should be on the phone not a separate overlay, these
feature paragraphs should be on the phone"*. Every number of the motion is
unchanged — the three windows, the held footage, the five beats, the crest —
but they are now painted into the phone's own screen. `InterludeScreen`
(`components/landing/Phone3D.tsx`) composites a 720x1566 canvas, the
recording's own frame size, and hands it to the glass as the screen texture:
the paused frame, then the seabed's navy rising from the floor of the screen on
the flood's crest turned horizontal (`floodEdgePath`/`floodEdgeLine`, imported,
never copied), then the heading and body in white. At either edge of a window
the water's cover is 0, so the composite IS the video frame and the swap into
and out of it has nothing to jump. Three rules follow, each measured rather
than chosen:

- **The water is opaque, not 0.92.** The overlay was translucent so the words
  behind it showed through; on the glass what showed through was the
  recording's own timeline, and the frame read as a dimmed video rather than as
  water.
- **The glass stops mirroring the room while it is under water.** At the tuned
  roughness the two key lights lay a broad specular sweep across the top half
  of the screen — the highlight the owner asked for over the recording, but the
  brightest thing on the frame over near-black water. Roughness, clearcoat and
  environment intensity ramp to their `wet` values on the water's own cover:
  the white ink went from (192,193,207) on a (129,129,140) ground to a true 255
  on (70,71,89), 9.1:1.
- **Below `md` the phone comes forward.** The stacked mobile layout gives the
  scene phone 40svh, which renders the body face at under 4 CSS px. The phone
  grows to 78% of the viewport as the water rises and returns to its rect as it
  drains — a pure map of scroll like everything else, 0 at both window edges.

The paragraphs also ship as visually-hidden DOM in the word stack: canvas text
reaches no screen reader.

**The still deep arrives ON the frozen frame, and the cards are below the
water (owner ruling, 2026-09-04, second pass).** The first build of the
underwater ground scrolled into view and the owner rejected it three times over:
*"after the transition to the features section clears that's when the wiggly
lines should show, right now there's a huge white gap"*, then — on the grid's
top edge riding up through a blank white viewport — *"there's still this
transition problem, freeze the frame or something"*, then *"also those wiggly
lines should move"* and *"the cards look like they're above the water when they
should be below the water, me moving the cursor over them should distort how
they look"*. Three rulings follow, and each is a number rather than a taste:

- **The water has no edge, because it is not placed on the page.** The grid's
  canvas is `position: fixed` over the whole viewport and its opacity is a pure
  map of scroll — while the frame underneath is still the checker's own frozen
  white, and before the cards' wrapper has reached the fold at all. The calm
  settles INTO the grid on the spot; nothing arrives from below. The grid is
  anchored to the VIEWPORT, not the page, for the same reason: a ruling that
  slid would be the only thing moving on a frame whose job is to be still, and
  it would then slide under pinned cards.
- **A hand-off is anchored to the PICTURE, never to the track that drives it.**
  The first fix for the white gap tied the fade to the end of the checkerboard's
  scroll track, and left ~160px of a completely blank white viewport, because the
  checkerboard's ink is gone *before* its track ends: `stillWater()` thins the
  settled water to zero width at choreography progress ≈0.97, which is ~112px of
  wheel earlier. Anchor to the track and you are describing the machine; anchor
  to the picture and you are describing what the reader sees. So the rise now
  runs between the checkerboard's own two picture events — it starts at
  `STILL_AT` (the field has gone flat and begins to thin) and reaches 1 at
  `CHECKER_INK_GONE` (that water is gone), both read out of `checker-flip-grid.ts`
  rather than retyped. 58.9svh → 30.1svh of lead, a 28.9svh rise; the grid is at
  95% while the checker still has its last visible ink, so there is no scroll
  position at which the viewport carries neither. Measured across nine bands at
  1440×900 and 375×812: minimum ink 3.7% and 2.4%, never 0.
- **A displacement scale is a fraction of the thing it bends, not a length.**
  `feDisplacementMap`'s `scale` is absolute in the filtered element's user space,
  so one 14px number made a 335px-wide phone card warp four times as hard as a
  1240px desktop one and sheared its body copy past reading. The scale now falls
  with the element's width from that reference, floored so a narrow screen still
  bends visibly. On touch the drag is the only way to see this effect at all, so
  it has to survive the small width rather than be switched off there.
- **"Slow" is a velocity, not a period.** The wobble drifted a full cycle a
  minute and moved 0.012px per frame, which is not motion anyone can see. It is
  now 0.36px/frame at peak, ~0.20 typical, with the crest travelling 222px/s
  along each line: a current passing through the ruling rather than the ruling
  wagging in place.
- **Under the water means refracted, not tinted.** The same height field that
  bends the grid drives an SVG `feDisplacementMap` (scale 14px, R/G) on the
  cards' grid, fed by a 96x96 tile painted from the field's gradient at 15fps
  and switched off entirely below a height threshold — a page nobody has
  touched carries no filter at all. The tile describes ONE VIEWPORT laid over a
  neutral flood, because the height field only exists for one viewport and a
  tile stretched over the mobile column's thirteen came back melted. The
  caustic above the cards is ink gained in the troughs, never light added: the
  white-ground rule above still holds. Two costs are accepted and measured: the
  cards' `backdrop-filter` is switched off while the filter is on (a filter is
  a backdrop root, and leaving it laid a fog over the copy), and the section
  heading, which sits outside the grid, does not bend.

**The testimonial band (owner ruling, 2026-09-04).** *"Create a testimonial
section after the pixel field... These cards should be different shades of blue
and the top and bottom of this section should be liquidy and fluid bouncy... and
as you scroll past the 2 rows scroll faster, and the top and bottom of the fluid
of the section only react when scrolling."* Between the still deep (white) and
the floor (pricing), `components/landing/Testimonials.tsx` is the darker water in
between: the seabed navy `--loud`, two rows of quote cards in five blues running
opposite ways as a pure map of `scrollY`, held between two liquid edges whose
bulge is `tanh` of scroll VELOCITY through one under-damped spring, so they are
still at rest and settle inside 600 ms. Still, not straight: they carry a fixed
22px two-crest wave that the bulge rides on, because a flat resting edge
measured correctly and read as a section boundary. The band overlaps each
neighbour by its own edge strip in PAINT only (`margin-block: -80px` against an
equal `padding-block`), and the strips paint the navy on one side of the curve
and leave the other side TRANSPARENT, so a neighbour is never covered. Half of
each strip overlaps a neighbour and needs nothing behind it; the other half is
the band's own padding, and that half carries a plate in the neighbour's ground
colour (see the seam paragraph below). The quotes are not
in the catalogue and never will be: a testimonial is a quotation, so the five
live in `testimonials-data.ts` and render `lang="en"`, and only Ripple's own
words around them are translated.

**The testimonial band, four rulings later (owner, 2026-09-04).** *"scrolling
down should make the border between these 2 sections flow not just scrolling
up"*, *"the defualt state of the border of this section needs to be more wavy
and not flat"*, *"same with the bottom border"*, and, pointing at the eyebrow
"IN THEIR OWN WORDS" and the sub line "Five people who post with Ripple every
week, on what changed.": *"remove these"*. Three things changed and one number
was the whole of the flat edge. **The ground plate is inset by a WHOLE strip
height (160px), not by half of one.** Inset by 80px it began exactly at the
curve's midline, so it painted flat navy across every trough and left only the
crests visible: a 22px resting wave measured 5px at the top edge in a capture,
which is precisely what the owner was looking at. **The velocity map is even.**
`edgeSwell` reads the MAGNITUDE of the scroll speed, so a flick either way
grows the same wave; the sign survives only in `stepPhase`, as the direction
the crests travel. **The resting wave is three low-frequency terms whose phases
walk at different rates**, 3 to 5 crests across the width, drifting a few px a
second forever, so the boundary breathes on a parked page instead of freezing
into a rule; reduced motion keeps that shape, static. Measured at 24 columns:
24px crest to trough at rest at 1440 and 26px at 390, over 60px while scrolling
in either direction, back to the resting wave inside a second. The header is
the heading alone now; `testimonials.eyebrow` and `testimonials.caption` are
deleted from all five catalogues (the ledger falls 416 to 414).

**Deleting the sub line left a blank half, so the heading took the column
(2026-09-04).** *"remove these"* also removed the two column header grid the
sub line lived in, and the heading kept the `max-w-[16ch]` cap it had been
given to share that row. Measured at 1440: the heading ended at x=694 of a
1440 viewport and the right half of the band was empty navy, which is the
blank half the owner keeps sending back. The column inside `.landing-container`
is 1240px wide there, and "Creators who run on Ripple" sets in ONE line at
1183px, 95% of it, at 96px. So the cap is gone and the type is
`clamp(2.1rem, 6.7vw, 6rem)`: one line filling the band at 1440, and an
untouched 33.6px floor at 390, where it still wraps to two lines. The four
translated headings are longer and simply wrap, because the heading was never
given a nowrap.

**The quote card's corner is `var(--radius-card)` (12px) and cannot be 24px
here.** The first build set `calc(var(--radius-card) * 2)` through a named
constant because 12px reads mean on a 380px quote plate, and it was red the day
it landed: `__tests__/radius-vocabulary-guard` reads the EXPRESSION at the call
site, so neither arithmetic on a token nor a constant holding one is
vocabulary. A 24px corner would need a fifth token in `app/globals.css` or an
allowlist entry in the guard, and both files belong to other lanes. The token
is the ruling, so the token is what the card gets, written where the guard can
see it.

**The bottom seam was a white crescent, and "transparent means the neighbour
shows through" was only ever half true (2026-09-04).** A verifier's capture at
1440 found a bright band up to 15px tall sitting between the navy and the Klein
pricing stage, right where the band claimed it could not have a seam. The
reasoning that shipped with the first build was wrong by exactly one half: each
160px edge strip overlaps its neighbour for 80px, and behind THAT half the
neighbour really does show through, but the other 80px is the band's own
padding, and behind it there is no neighbour at all, only `document.body` at
`#F7F7F5`. At the top the Hall of Fame is `#FFFFFF`, so off-white on white was a
1.03:1 hairline nobody could see. At the bottom the pricing section paints no
ground of its own (`rgba(0,0,0,0)`; the Klein comes from the stage inside it),
so wherever the curve rose above the midline the page painted body white where
Klein belonged, and the real boundary read as a dead straight rule 80px lower.
The fix is two plates, each covering only the INNER 80px of its strip, in the
neighbour's own ground: `#FFFFFF` above (the `PAPER` every white landing section
uses) and `var(--landing-blue)` below (the measured `rgb(0, 47, 167)` of the
pricing stage). They stop at the band's padding edge, so neither neighbour is
covered by a pixel. Measured over the seam rows of a capture: 3186 near-white
pixels before, 0 after at 1440 and 0 at 375, and a column walk crosses straight
from `2,9,58` to `0,47,167` with no intermediate value at any x. ⚠️ The two
colours are now a contract with the neighbours: if either ever changes ground,
the crescent comes back in that colour.
