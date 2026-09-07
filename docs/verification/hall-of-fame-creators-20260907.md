# Hall of Fame additions — September 7, 2026

Adds the owner's supplied portraits for `@trywithbry`, `@baterinajomar`, and
`@akira.ugc` at indices 19–21. Original source files are retained under
`assets/hall-of-fame/`; only sampled point data ships to browsers. No repainting.
The existing offline builder generated each appended 48,000-point block with
its normal centered aspect-preserving fit. All original 19 cards and the first
4,560,000 binary bytes are unchanged. Final binary: 5,280,000 bytes, 22 cards.
SHA-256: `92aa7e92cbdf8ab5f75569ca24844bdf24bfabdff3655aea187dee642c406371`.

Handle-only cards have no invented display name. The main caption falls back
to the handle; the secondary handle appears only when a name also exists.
Existing manifest-count cache versioning and animation code are unchanged.

Verification:
- Existing name-required test failed first on the new handle-only cards.
- Two focused Hall of Fame suites: 18 tests passed.
- TypeScript passed with a 6 GB heap; the first default-heap attempt exhausted
  its heap, so it was not counted as a successful check.
- Real HallOfFame component rendered at 1440×900 and 390×900 through the
  development-only `/review/hall-proof?hofDebug=1` route. All three supplied
  portraits and single handle captions were opened and visually compared.
- Both normal-motion finished formations and reduced-motion stills were
  captured. Reduced-motion frame counts stayed unchanged. Capture-only seeded
  random values `.05`, `.0477`, `.0455` select indices 19, 20, 21 from the real
  22-card shuffled bag. Normal mode used the existing manual debug clock to
  finish the fly-in (`manual=true; tick(2000); tick(1)`). No point data was
  substituted in the browser.
- Proof images: `/private/tmp/ripple-hall-final-{1440,390}-{19,20,21}.png` and
  `/private/tmp/ripple-hall-reduced-{1440,390}-{19,20,21}.png`. Earlier random
  multi-morph captures were rejected because they caught transition frames.

This is local proof. Parent release owner runs the combined mandatory gate and
verifies the deployed manifest, binary hash and production rendering.
