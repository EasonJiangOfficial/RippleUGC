VERDICT: BLOCK

1. `lib/brand-theme.ts:316` [BLOCKER] Links are measured only against `--background`, despite rendering on `--surface`/`--elevated`. Pale `#FDF0D5` with background `#6F6F6F` derives `#FDF2DB`—4.52:1 on the ground but only 3.92:1 on the resulting translucent surface. Button labels remain safe; links do not.

2. `__tests__/design/palette-contrast.test.ts:201` [SHOULD-FIX] The “EVERY documented ratio” guard only reads the first ratio in inline declaration comments; prose and the main spec tables are skipped. Missed false claims include Day focus 9.80→10.24, faint 5.27→5.32, border 3.41→3.43, selection 11.31→11.80, loud link 6.97→6.69, success 5.49/6.02→5.54/5.78, and warning 5.63→5.68.

3. `__tests__/design/palette-contrast.test.ts:248` [SHOULD-FIX] Allowing equality is necessary for neutral `#FAFAFA`, but `R >= G >= B` is a weakened guard: both explicitly rejected bone grounds, `#F8F5F0` and `#FAF9F7`, still pass. Replace it with a neutral/exact-ground assertion.

4. `__tests__/design/palette-contrast.test.ts:265` [SHOULD-FIX] Requiring six 30-degree buckets does not guard the stated “eight distinct hues” goal; duplicate chart slots can pass. Assert eight distinct hues/colors as well.

5. `lib/__tests__/brand-theme-accent.test.ts:340` [NIT] Calling the same deterministic function twice with equivalent objects cannot establish brand/community parity; the subsequent portal-level assertion is the meaningful guard.

6. `app/globals.css:63` [NIT] The comments/spec still call the final neutral, achromatic ground “WARM BONE” and claim the 37.5° tint base has exactly the ground’s hue.
