# Ripple Invoice — Reference Design Spec (from Ripple-Invoice-CreatorCatalyst.pdf)

Authoritative layout spec, extracted visually from the owner's reference PDF (2 pages, US Letter,
portrait). The rendered invoice must match this EVERY time; only the VARIABLE fields change.

Implementation: `lib/invoice/invoice-svg.ts` (layout) + `lib/invoice/invoice-pdf.ts` (SVG → PNG →
PDF assembly). This file is the design CONTRACT — update it whenever the rendered layout changes.

## Tokens
- Background (both pages): warm cream/off-white, ~#F4F1EA
- Ripple blue (accents, labels, total tile, waves): ~#3B7BF6 (sample from logo asset if available in repo)
- Ink black: ~#111111; body grey text: ~#555
- Light grey block (p2 header behind logo): ~#E9E6DE
- Display face: very heavy grotesque sans (INVOICE headlines), tight tracking; body: clean sans
  (repo's UI font, e.g. Inter); micro-labels + mono details: monospace, uppercase, wide letter-spacing
  (e.g. "P R E P A R E D  F O R" style — space-separated caps)
- Corner "+" registration marks in all four corners of both pages (small, grey)
- Vertical micro-text along page edge (mono, rotated 90°): p1 right edge + p2 left edge:
  "{YYYY—NNNN} /// 37.5485°N 122.9886°W /// {MON YYYY}" — coordinates are FIXED brand flourish

## Page 1 — Cover
1. Top-left: concentric quarter-circle wave arcs (alternating Ripple-blue and grey/cream stripes)
   bleeding off the top-left corner, ~40% page width.
2. Top-right: Ripple logo — blue wave mark + black "Ripple" wordmark.
3. Under logo: bordered stamp box — line 1 (blue mono, spaced): "INVOICE N°"; line 2 (black mono,
   larger): "RPL—{YYYY}—{NNNN}" (em-dashes); line 3 (small grey mono): "001 / 002".
4. Center-left display: THREE stacked "INVOICE" headlines, full width ~55%: (a) outline black,
   (b) outline blue, (c) SOLID black with the "O" in solid blue.
5. Halftone divider band: rows of blue dots fading in size left→right (4 rows).
6. Note section: blue mono spaced label "A NOTE FROM RIPPLE"; bold greeting "Hi {Org} —";
   body paragraph (see VARIANTS); second short paragraph: "Full line-item detail is on the following
   page. Questions about seats or billing? Reach us any time at billing@rippleugc.com."
   (for FLAT variant say "Questions about billing?"); mono sign-off "— The Ripple UGC Team".
7. Bottom summary strip (top rule + 2 vertical rules, 3 columns):
   "PREPARED FOR / {Org}", "ISSUED / {MM.DD.YYYY}", "TOTAL DUE / ${total}".

## Page 2 — Detail
1. Header: light-grey rectangle block top-left containing Ripple logo; stamp box top-right
   (same as p1 but "002 / 002").
2. Single giant SOLID black "INVOICE" headline; halftone dot band under it.
3. Meta table (4 columns, top+bottom rules, vertical rules between): ISSUE DATE {MM.DD.YYYY} /
   DUE DATE {MM.DD.YYYY} / TERMS {e.g. DUE ON RECEIPT} / CURRENCY {USD ($)} — labels blue mono
   spaced caps, values bold black mono.
4. Two columns: FROM — "Ripple UGC" bold, then "billing@rippleugc.com", "rippleugc.com";
   BILL TO — "{Org}" bold, "Accounts Payable", service descriptor line
   (seat: "Per-creator platform licensing — {cohort descriptor}"; flat: e.g. "Platform licensing — flat monthly").
5. Line-item table: header row (blue mono spaced): DESCRIPTION | QTY | UNIT PRICE | AMOUNT with
   heavy top rule; item: bold title "Ripple UGC — Creator Access" (or per-invoice service title),
   grey sub-description; QTY/UNIT PRICE/AMOUNT right-aligned. Supports multiple line items.
6. Left column below table: "NOTES" (blue label) — seat variant: "Seat count reflects {N} active
   creators on Ripple UGC as of the issue date. Payment due upon receipt." flat variant: flat-fee
   phrasing. Then "PAYMENT" (blue label) — "Payable via {methods list}." + "Transfer details
   available on request." + "Reference: RPL—{YYYY}—{NNNN}". Methods list is per-invoice from
   {PayPal, Wise, ACH, wire transfer} (owner default: all four).
7. Right column: "Subtotal ${x}" and "Tax (0%) $0.00" rows with rules (tax % editable), then the
   BLUE TOTAL TILE: small white mono "TOTAL DUE — {MM.DD.YYYY}", huge white bold "${total}",
   small caption "{N} CREATORS × ${rate} / SEAT" (seat) or "FLAT MONTHLY FEE — {MON YYYY}" (flat),
   halftone dots in tile's top-right.
8. Footer band (full-width Ripple blue with subtle wave lines): white bold script-ish "Thank you."
   + white mono spaced "RIPPLE UGC /// MAKE WAVES"; large white wave mark bottom-right.
9. Left-edge vertical micro-text: "RIPPLE UGC — CREATOR BILLING /// DOC 002—002 /// 37.5485°N
   122.9886°W /// {MON YYYY}".

## Variable vs fixed
VARIABLE: org name, structure (SEAT_BASED | FLAT_MONTHLY), seats N, per-seat rate, flat fee,
line items (title/desc/qty/unit/amount), issue date, due date, terms, invoice number sequence,
period ("July 2026"), note paragraph auto-composed from structure, payment-methods subset, tax %.
FIXED: all layout, colors, waves, halftones, coordinates flourish, FROM block, billing@rippleugc.com,
"MAKE WAVES", registration marks, stamp-box format, page count 001/002 + 002/002.

## Auto-composed cover paragraph
SEAT: "Thanks for putting your creators on Ripple. This invoice covers platform access for the {N}
creators currently active on Ripple UGC, billed at ${rate} per creator seat for {Month YYYY}."
FLAT: "Thanks for putting your creators on Ripple. This invoice covers platform access for
{Org} on Ripple UGC, billed as a flat monthly fee for {Month YYYY}."
(Editable override allowed; default composed.)

## Numbering
"RPL—{YYYY}—{NNNN}" — NNNN zero-padded sequential per year (e.g. 0042). Server-assigned,
monotonic, never reused; editable only before first issue.
