/**
 * THE CREATOR TESTIMONIALS, AND THE FIVE BLUES THEY ARE PAINTED IN.
 *
 * Owner, 2026-09-04: *"Create a testimonial section after the pixel field...
 * Instead of the images have cards with the quotes of these people, along with
 * their name at the bottom. These cards should be different shades of blue."*
 *
 * ═══ WHY THE QUOTES ARE NOT IN THE i18n CATALOGUE ═════════════════════════
 * A testimonial is a QUOTATION. Translating one puts words a real creator did
 * not say inside their quotation marks, under their real name, on a marketing
 * page. So the quotes and names live here, are rendered with an
 * explicit `lang="en"` (so a screen reader in an Urdu page switches voice for
 * them rather than reading English through an Urdu phoneme table), and the
 * only strings that DO go through `useEditorT("landing")` are the section's
 * own furniture: the eyebrow, the heading, the caption, the role line under
 * each name and the two expand labels. Those are Ripple speaking, not a
 * creator.
 *
 * ⛔ NO EM DASHES. `__tests__/copy/no-emdash-ui.test.ts` is a floor for the
 * app's copy and these quotes were transcribed with commas and colons where
 * the survey answers had dashes. The wording is otherwise verbatim; the only
 * other edits are Maria's numbered survey answers folded into one paragraph
 * and bucketsonly's separate bug list left out (it is feedback, not a
 * testimonial).
 *
 * ═══ THE COLOURS ══════════════════════════════════════════════════════════
 * Five shades of blue, from the page's own Klein down to the seabed and back
 * up to a pale tint, each measured against its ink (the numbers below are
 * WCAG contrast ratios, computed, not estimated):
 *
 *   Klein       #002FA7 (`--landing-blue`) on white ink   10.69:1
 *   deep navy   #0C2068                    on white ink   14.77:1
 *   mid blue    #2B55D8                    on white ink    6.19:1
 *   light tint  #8FB2F0                    on #08122E      8.62:1
 *   pale        #DDE9FC                    on #0A1435     14.72:1
 *
 * The role line under each name is the same ink at 84% opacity; the worst of
 * the five blends (mid blue) measures 5.0:1, still over the 4.5:1 floor.
 *
 * ⚠️ THESE ARE INLINE HEX VALUES ON PURPOSE, not Tailwind palette classes
 * (`__tests__/design/no-hardcoded-palette.test.ts` bans those outright) and
 * not new tokens: four of the five exist only inside this one band, so a
 * global token for each would be five tokens with one consumer. Klein is read
 * from `var(--landing-blue)` at the call site rather than retyped.
 */

/** One card. `ink` is the quote and name colour; `dark` picks the glass rim. */
export interface Testimonial {
  /** Stable key: the React key and the test's handle on a card. */
  readonly id: string;
  /** The creator's name, as they gave it. A proper noun, never translated. */
  readonly name: string;
  /** Their words, verbatim. English, always: see the docblock. */
  readonly quote: string;
  /** Card ground. A CSS colour, `var(--landing-blue)` for the Klein card. */
  readonly ground: string;
  /** Quote and name colour. */
  readonly ink: string;
  /** `true` when the ink is white, which decides which glass rim recipe fits. */
  readonly dark: boolean;
  /** A 640px card instead of 380px, for the two long answers. See below. */
  readonly wide?: true;
}

/**
 * Above this many characters a quote cannot fit nine lines at 1440 and gets a
 * clamp plus an expand control. Derived, not guessed: a 380px card less its
 * 28px of inline padding leaves 324px, which at 18px Inter carries about 44
 * characters, so nine lines is about 400. A 640px `wide` card holds about 76
 * per line, so nine lines is about 690.
 *
 * ⚠️ TWO QUOTES ARE OVER THE NARROW FIGURE AND ONLY ONE IS CLAMPED. Maria's
 * runs to 435, which is ten lines on a 380px card and under six on a wide one,
 * so her card is `wide` and her words are read whole. Ryan's runs to 1050,
 * which is past nine lines even at 640px, so his is the ONE card on the page
 * that carries an expand control. Widening was preferred wherever it worked:
 * a control that hides a single line is worse than no control.
 */
export const QUOTE_CLAMP_CHARS = 400;
export const QUOTE_CLAMP_CHARS_WIDE = 690;

/** Whether this quote needs the clamp and the expand control. Pure. */
export function needsExpansion(quote: string, wide = false): boolean {
  return quote.length > (wide ? QUOTE_CLAMP_CHARS_WIDE : QUOTE_CLAMP_CHARS);
}

/** How many lines a clamped quote shows before the control. */
export const QUOTE_CLAMP_LINES = 9;

export const TESTIMONIALS: readonly Testimonial[] = [
  {
    id: "maria",
    name: "Maria",
    quote:
      "I really like the fact that I can schedule with the Google Drive feature which saves a lot of time. Oh and also the inspiration feature, as I can quickly do some research on what vids are working. Again, huge time saver. I started using Ripple when I started UGC 3 months ago and so it has become a huge part in my journey. Adding it into my systems has allowed me to scale to 10k because of all the time I can save, which I put back into filming.",
    ground: "var(--landing-blue)",
    ink: "#FFFFFF",
    dark: true,
    wide: true,
  },
  {
    id: "kamil",
    name: "Kamil Gulman",
    quote:
      "I liked how easy and simple it was to navigate. It 10x'd my workflow. I was able to post 5-6 times a day consistently, which helped me grow to $10K/mo with UGC. Super easy to use, no issues at all. 10/10, I would recommend it to anyone.",
    ground: "#DDE9FC",
    ink: "#0A1435",
    dark: false,
  },
  {
    id: "ryan",
    name: "Ryan",
    quote:
      "I love Ripple, it genuinely optimized my workflow like I never thought something could. As a UGC creator, finding viral formats, posting manually and managing 4-5 campaigns is braindead work. Ripple gave me the solution to these problems all in one platform. The inspiration tab saves me hours scrolling for viral formats, and provides me with the viral format and the script without scrolling and having AI tools transcribe it for me. On top of that, I do not have to post for 5 campaigns manually. I just record, get it edited, and then schedule it through the platform for it to be automatically posted on the dedicated social media platforms. Without Ripple I would've still been going insane doing all these manual steps, now I SAVE HOURS of my day by having everything accessible on ONE platform and I've already made 5K through UGC, by just batching and uploading through this method!",
    ground: "#0C2068",
    ink: "#FFFFFF",
    dark: true,
    wide: true,
  },
  {
    id: "bucketsonly",
    name: "bucketsonly",
    quote:
      "yo, ripple is heat, workflow almost quadrupled, i can batch record a couple hooks and a couple text clips, make 10-15 videos and then push them out throughout the week, essentially turning ugc into passive income",
    ground: "#8FB2F0",
    ink: "#08122E",
    dark: false,
  },
  {
    id: "thanush",
    name: "Thanush",
    quote:
      "Absolute Gem of a Tool. Genuinely saved me so much time and effort in the UGC space, it lowkey became addicting. One of the best features was the google drive link where you can drop all your videos for a particular campaign, and Ripple would automatically have the caption, hashtags, and timing scheduled and ready for you within seconds. The process of it all is so seamless it almost feels unreal and unfair. Eason is genuinely the GOAT. Ripple is fire, well worth it.",
    ground: "var(--landing-blue)",
    ink: "#FFFFFF",
    dark: true,
    wide: true,
  },
  {
    id: "hayden",
    name: "Hayden Chen",
    quote:
      "Favourite feature has to be the Google Drive link upload, was boutta bust my storage manually uploading and saving vids to my phone, I was deadass abt to drop a deal bc it was so annoying to manually post but ripple saved me bc now posting a weeks worth of vids takes 5 minutes. Still going strong and viral and just hit a 150k video posted by ripple!",
    ground: "#2B55D8",
    ink: "#FFFFFF",
    dark: true,
  },
] as const;

/**
 * The second row shows the same creators, rotated, so the two rows never carry the
 * same card at the same x while they travel in opposite directions. Rotating
 * rather than reversing keeps Ryan's wide card away from the row's own seam.
 */
export const ROW_TWO_ORDER: readonly string[] = [
  "hayden",
  "maria",
  "bucketsonly",
  "ryan",
  "kamil",
  "thanush",
];

/** The quotes, in row-two order. Throws at module load if an id ever drifts. */
export const TESTIMONIALS_ROW_TWO: readonly Testimonial[] = ROW_TWO_ORDER.map(
  (id) => {
    const found = TESTIMONIALS.find((tst) => tst.id === id);
    if (!found) throw new Error(`ROW_TWO_ORDER names an unknown id: ${id}`);
    return found;
  },
);
