/**
 * Shot 27 — the testimonial wall.
 *
 * SIX REAL PEOPLE, permissions secured (brief LOCKED DECISIONS, 2026-08-25):
 * Ryan, Spencer, Thanush, Maria, Gabriel, Kamil.
 *
 * ⚠️ The photos and the quotes below are PLACEHOLDERS. Swapping in the real
 * content is a one-file edit: drop the real jpg/png into `/public/testimonials/`,
 * set `photo` to its path, replace `status`/`quote`, and delete `placeholder`.
 * Nothing else in the wall reads these fields.
 */

export type Testimonial = {
  id: string;
  /** Real first name — these are real people. */
  name: string;
  /** Handle shown under the name. Placeholder until the real ones land. */
  handle: string;
  /** The status line, e.g. "$10k+ month UGC creator". */
  status: string;
  /** Short line on the card face. */
  quote: string;
  /** The longer written description shown on the flipped card (desktop only). */
  body: string;
  /** Path to a circular photo in /public. `null` renders the initial + a TBD tag. */
  photo: string | null;
  /** True while the copy above is stand-in text. Drives the on-card "PLACEHOLDER" tag. */
  placeholder: boolean;
};

export const TESTIMONIALS: Testimonial[] = [
  {
    id: "ryan",
    name: "Ryan",
    handle: "@handle-tbd",
    status: "$10k+ month UGC creator",
    quote: "PLACEHOLDER — Ryan's one-liner goes here.",
    body:
      "PLACEHOLDER BODY — Ryan's written description. Two or three sentences about the workflow before Ripple, what changed, and the number he cares about. Real copy pending.",
    photo: null,
    placeholder: true,
  },
  {
    id: "spencer",
    name: "Spencer",
    handle: "@handle-tbd",
    status: "$10k+ month UGC creator",
    quote: "PLACEHOLDER — Spencer's one-liner goes here.",
    body:
      "PLACEHOLDER BODY — Spencer's written description. Two or three sentences about the workflow before Ripple, what changed, and the number he cares about. Real copy pending.",
    photo: null,
    placeholder: true,
  },
  {
    id: "thanush",
    name: "Thanush",
    handle: "@handle-tbd",
    status: "$10k+ month UGC creator",
    quote: "PLACEHOLDER — Thanush's one-liner goes here.",
    body:
      "PLACEHOLDER BODY — Thanush's written description. Two or three sentences about the workflow before Ripple, what changed, and the number he cares about. Real copy pending.",
    photo: null,
    placeholder: true,
  },
  {
    id: "maria",
    name: "Maria",
    handle: "@handle-tbd",
    status: "$10k+ month UGC creator",
    quote: "PLACEHOLDER — Maria's one-liner goes here.",
    body:
      "PLACEHOLDER BODY — Maria's written description. Two or three sentences about the workflow before Ripple, what changed, and the number she cares about. Real copy pending.",
    photo: null,
    placeholder: true,
  },
  {
    id: "gabriel",
    name: "Gabriel",
    handle: "@handle-tbd",
    status: "$10k+ month UGC creator",
    quote: "PLACEHOLDER — Gabriel's one-liner goes here.",
    body:
      "PLACEHOLDER BODY — Gabriel's written description. Two or three sentences about the workflow before Ripple, what changed, and the number he cares about. Real copy pending.",
    photo: null,
    placeholder: true,
  },
  {
    id: "kamil",
    name: "Kamil",
    handle: "@handle-tbd",
    status: "$10k+ month UGC creator",
    quote: "PLACEHOLDER — Kamil's one-liner goes here.",
    body:
      "PLACEHOLDER BODY — Kamil's written description. Two or three sentences about the workflow before Ripple, what changed, and the number he cares about. Real copy pending.",
    photo: null,
    placeholder: true,
  },
];
