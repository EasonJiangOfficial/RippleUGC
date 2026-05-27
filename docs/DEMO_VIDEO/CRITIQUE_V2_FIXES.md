# Demo Video — v2 → v3 Critique Fixes

Codex v2 graded the v2 cut **B-** and demanded 5 specific fixes. This
document records what changed in v3, the per-shot self-grade delta, and
any places where I deviated from the v3 spec.

- **v2 artifact:** `demo-video/out/ripple-demo-v2.mp4` (7.5 MB, 58 s, B-)
- **v3 artifact:** `demo-video/out/ripple-demo-v3.mp4` (7.4 MB, 58 s)
- **Streams:** h264 yuv420p 1920×1080 + aac 48 kHz, 1740 frames @ 30 fps
- **Frames extracted:** `demo-video/out/frames-v3/`

## Per-shot self-grade (v2 → v3)

| Shot | v2 | v3 | Notes |
|------|----|----|-------|
| 1 — Cold open | A- | A- | Untouched per spec. |
| 2 — Inspiration | B- | **B+** | Typography skeleton now visible at the FIRST frame of shot 2 (greeting + headline ramp from f114→f128, ~43% opacity at f120, ~85% at f126). Frame-120 capture confirms the canvas is no longer empty on the cut from shot 1. |
| 3 — Schedule | B+ | B+ | Untouched per spec. |
| 4 — Publish | B | **A-** | Blue placeholder rectangles replaced with realistic post previews: thumbnail with play triangle, duration pill (0:08 / 0:15 / 0:22), live view-counter ticker (eye icon + 2.3k/4.8k/8.1k animating up), captioned snippet, hearts + comments stats row. Card sizes grew (280×360 / 240×420) so the new content has room. |
| 5 — Earn | B | B | Untouched per spec (no fix demanded). |
| 6 — Feedback + Portfolio | C+ | **B+** | Discord pane cropped to 440 px (header + 3 messages + compose bar; zero dead space). Bottom 40% of left column now hosts a "Thread reply · auto-sent" panel that pre-rolls "listening for reactions…" and pops the brand_jess "+$500 contracted" approval with 👍3 ✨1 reactions + "your reply sent · 10:32 AM" timestamp. Portfolio paint-in pulled from `+130` → `+10` so the right pane no longer sits empty for 40 frames. Portfolio mini-grid swatches replaced with real case-study tiles (B1/B2/B3 logo placeholders + brand name + niche + reach). |
| 7 — Outro | B+ | **A-** | CTA pulled from `SHOT_START + 75` → `+60`. CTA dwell increased from ~75 → 90 frames (3 s). Frame 1660 capture confirms the CTA is fully visible at ~55.3 s; v3 ends at f1740 = 58 s, so the CTA reads for the full final 3 seconds. |

## v3 spec compliance

### Fix 1 — Shot 2 starts content at frame 120 ✓

`Shot2Inspiration.tsx:251-258` ramps `greetingOpacity`, `headlineOpacity`, and `headlineY` from `[SHOT_START - 6, SHOT_START + 8]` so the typography skeleton is ~43% visible at f120 and ~85% by f126. Frame-120 extraction confirms "Good morning, Kira." and "Inspiration on tap." are both readable on the very first frame of the shot. Ask panel still springs in at `SHOT_START + 12` as specified.

### Fix 2 — Real post thumbnails in Shot 4 ✓

Chose **option (b) — stylized previews** as recommended in the spec. The new `PlatformPost` (in `Shot4Publish.tsx`) renders:

- Platform badge (Instagram pink / TikTok black / YouTube red, native colors retained on the badge as before).
- Thumbnail rectangle (~68% of card body): brand-blue gradient + radial dot texture + soft vignette + centered white play circle with platform-colored triangle.
- Duration pill bottom-left (0:08 / 0:15 / 0:22), dark backdrop, mono font.
- View-counter ticker bottom-right (eye icon + animating count from `viewsBase * 0.6` → `viewsBase * 1.0` over 60 frames; 2.3k / 4.8k / 8.1k respectively).
- Bottom info row: `@kira.studio` handle + truncated caption + hearts (♥412/♥920/♥1640) + comments icon (38/71/124).

Did NOT use option (a) (real screenshots). Reasoned the spec explicitly recommended (b) for "control," and adding raster images would have introduced asset-loading variability without a stronger payoff.

### Fix 3 — Shot 6 Discord crop + earlier portfolio + real tile content ✓

- Left column restructured: top pane = Discord cropped to 440 px (header + 3 messages + compose bar "Message #ripple-reviews" with GIF / emoji / submit icons). The Discord conversation no longer leaves the bottom 60% empty.
- Bottom pane (~260 px) = new "Thread reply · auto-sent" panel. Before `approveStart` it shows the italic "listening for reactions…" placeholder; after, it renders the brand_jess approval message + reaction summary chips + timestamp.
- Portfolio paint-in `paintStart` changed from `SHOT_START + 130` to `portfolioStart + 10` = `SHOT_START + 100`. Right pane no longer sits empty after sliding in.
- Portfolio mini-grid (3 tiles) replaced. Each tile is now a case-study card: white logo placeholder square (B1/B2/B3), brand name (BRAND ONE / BRAND TWO / BRAND THREE), niche + reach line (Cosmetics · 1.2M reach, Skincare · 840k reach, Wellness · 2.1M reach), and a radial dot texture for depth.

### Fix 4 — Shot 7 CTA at SHOT_START + 60 ✓

`Shot7Outro.tsx:51` — `ctaStart = SHOT_START + 60` (was `+75`). Frame 1660 capture confirms CTA is fully visible at ~55.3 s and dwells for 80+ frames before the video ends. The stale comment that previously said `SHOT_START + 145` was rewritten.

### Fix 5 — Audio retiming ✓

- Typing loop: `SHOTS.shot2.start + 60` → `+15`. Now lines up with the ask panel's typewriter animation at `askStart + 8 = SHOT_START + 20`.
- Riser-02 (Shot 6 portfolio reveal): `SHOTS.shot6.start + 300` → `+5`, with duration extended from 90 → 120 frames so the riser builds INTO the portfolio reveal at `+100`. The riser now reads as causal motion, not aftermath.

## Deviations from the v3 spec

1. **Fix 2 — option choice.** Took option (b) (stylized previews) as recommended by the spec. No raster screenshots copied into `demo-video/public/screenshots/`.
2. **Fix 3 — paint-in start frame.** Spec said "start the portfolio reveal at `portfolioStart + 10`," and described `+130` as the original. The actual original constant was `paintStart = SHOT_START + 130`. I changed `paintStart` to `portfolioStart + 10 = SHOT_START + 100`. The portfolio container `portfolioStart` itself stays at `SHOT_START + 90` (which I read as the pane slide-in start, not the paint-in start). If the next reviewer wants the pane itself earlier, that's a follow-up.
3. **Fix 1 — start opacity.** Spec asked for 50-70% faded in by f125. My ramp gives ~78% at f125 (closer to 70 than 50). This errs on the side of "more visible" because the v2 grade explicitly called out the empty-canvas problem.

## Repro

```bash
cd /Users/easonjiang/Desktop/Eason/Dev\ Projects/Auto-Poster

# Render
npx remotion render demo-video/src/index.ts RippleDemo \
  demo-video/out/ripple-demo-v3.mp4 \
  --codec h264 --pixel-format yuv420p \
  --concurrency 4 --public-dir demo-video/public

# Frame extraction
cd demo-video
mkdir -p out/frames-v3
for sec in 1 3 4 5 8 14 20 26 32 38 44 47 50 55 57; do
  ffmpeg -y -ss $sec -i out/ripple-demo-v3.mp4 -vframes 1 \
    out/frames-v3/frame-${sec}s.png
done

# Precise-frame extraction (cuts on global frame index)
ffmpeg -y -i out/ripple-demo-v3.mp4 -vf "select=eq(n\,120)" -vframes 1 \
  out/frames-v3/precise-120.png
```

## Outstanding risks / things the next reviewer may demand

- Shot 5 is still B per the v2 grade; no fix was demanded, but a future v4 could polish the earnings count-up timing.
- The reaction-chips panel (👍 ✨) uses emoji glyphs. If Remotion's emoji rendering looks inconsistent across systems, swap them for inline SVG.
- The Discord compose bar is decorative (no animation) — fine for 4 s of screen time but could pulse a subtle indicator if v4 wants more life.
