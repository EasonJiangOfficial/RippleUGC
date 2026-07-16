/**
 * Pure SVG layout builder for the two-page admin invoice PDF. Matches
 * docs/maps/invoice-design-spec.md (extracted from the owner's reference
 * design, Ripple-Invoice-CreatorCatalyst.pdf) — layout, colors, and flourish
 * are FIXED; only the fields on InvoiceRenderData vary the output.
 *
 * Pure function of data — no DB/network access, no Date.now(). Renders at a
 * US-Letter-proportioned 850x1100 viewBox (100 units/inch); the caller
 * (invoice-pdf.ts) rasterizes at a higher pixel width for ~300dpi output.
 */
import type { InvoiceRenderData } from "@/lib/invoice/invoice-types";
import {
  composeCoverParagraph,
  composeNotesParagraph,
  composePaymentLine,
  composeQuestionsLine,
  composeServiceDescriptor,
  composeTotalTileCaption,
} from "@/lib/invoice/invoice-service";
import { formatInvoiceNumberDisplay } from "@/lib/invoice/invoice-number";

export const PAGE_W = 850;
export const PAGE_H = 1100;

const BG = "#F4F1EA";
const BLUE = "#3B7BF6";
const INK = "#111111";
const GREY = "#5A5A5A";
const GREY_MUTED = "#9A968C";
const LIGHT_GREY = "#E9E6DE";
const RULE = "#C9C4B6";

const SANS = "Inter, sans-serif";
const MONO = "'JetBrains Mono', monospace";

// ─── Small helpers ───────────────────────────────────────────────────────────

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmtMoney(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(d: Date): string {
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const yyyy = d.getUTCFullYear();
  return `${mm}.${dd}.${yyyy}`;
}

function fmtMonYear(d: Date): string {
  return d
    .toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })
    .toUpperCase();
}

/** Ellipsize long org names (and line-item titles) so a single-line field
 *  never overflows its box. */
function ellipsize(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/** Average-glyph-width model (Inter regular ≈ 0.52 * fontSize per character
 *  — close enough for a print layout with generous line boxes; exact
 *  shaping isn't worth a dependency) converted to a per-line character cap. */
function maxCharsForWidth(fontSize: number, maxWidth: number): number {
  const charWidth = fontSize * 0.52;
  return Math.max(1, Math.floor(maxWidth / charWidth));
}

/** Greedy word-wrap using the average-glyph-width model above. A single
 *  "word" (no whitespace) longer than the per-line cap — e.g. a pasted URL
 *  or a run of characters with no spaces — is hard-broken into cap-sized
 *  chunks instead of being emitted verbatim, which is what let long
 *  unbroken tokens overflow past the QTY/UNIT PRICE/AMOUNT columns. */
function wrapText(text: string, fontSize: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const maxChars = maxCharsForWidth(fontSize, maxWidth);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > maxChars) {
      if (current) {
        lines.push(current);
        current = "";
      }
      let remaining = word;
      while (remaining.length > maxChars) {
        lines.push(remaining.slice(0, maxChars));
        remaining = remaining.slice(maxChars);
      }
      current = remaining;
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function textLines(
  lines: readonly string[],
  x: number,
  y: number,
  lineHeight: number,
  attrs: string,
): string {
  return lines
    .map((line, i) => `<text x="${x}" y="${y + i * lineHeight}" ${attrs}>${esc(line)}</text>`)
    .join("\n");
}

// ─── Registration marks + vertical edge micro-text ──────────────────────────

function regMark(x: number, y: number): string {
  return `<path d="M ${x - 5} ${y} L ${x + 5} ${y} M ${x} ${y - 5} L ${x} ${y + 5}" stroke="${GREY_MUTED}" stroke-width="1"/>`;
}

function registrationMarks(): string {
  const inset = 22;
  return [
    regMark(inset, inset),
    regMark(PAGE_W - inset, inset),
    regMark(inset, PAGE_H - inset),
    regMark(PAGE_W - inset, PAGE_H - inset),
  ].join("\n");
}

function verticalEdgeText(text: string, x: number, fromTop: boolean): string {
  // Rotated 90°, running bottom-to-top along the page edge.
  const y = PAGE_H - 60;
  const rotate = fromTop ? -90 : -90;
  return `<text x="0" y="0" transform="translate(${x} ${y}) rotate(${rotate})" font-family="${MONO}" font-size="8" letter-spacing="2.5" fill="${GREY_MUTED}">${esc(text)}</text>`;
}

// ─── Ripple wordmark (wave glyph + "Ripple" text) ───────────────────────────

function rippleLogo(x: number, y: number, scale: number, wordFill: string): string {
  // Simplified stacked-arc wave mark + bold wordmark, echoing the brand mark
  // used elsewhere in the app (a fan of concentric wave strokes).
  const arcs = [0, 1, 2, 3, 4]
    .map((i) => {
      const r = 6 + i * 4;
      const yOff = i * 1.4;
      return `<path d="M 0 ${18 - yOff} A ${r} ${r} 0 0 1 ${r * 1.4} ${18 - yOff}" fill="none" stroke="${BLUE}" stroke-width="3" stroke-linecap="round"/>`;
    })
    .join("");
  return `<g transform="translate(${x} ${y}) scale(${scale})">
    <g transform="translate(0 -4)">${arcs}</g>
    <text x="34" y="24" font-family="${SANS}" font-size="26" font-weight="800" fill="${wordFill}">Ripple</text>
  </g>`;
}

// ─── Halftone dot band ───────────────────────────────────────────────────────

function halftoneBand(x: number, y: number, width: number, rows: number): string {
  const cols = 34;
  const gap = width / cols;
  const dots: string[] = [];
  for (let r = 0; r < rows; r++) {
    const rowY = y + r * 9;
    for (let c = 0; c < cols; c++) {
      const frac = c / (cols - 1); // 0 (left, large) -> 1 (right, tiny)
      const radius = Math.max(0.4, 3.4 * (1 - frac) ** 1.3);
      const opacity = Math.max(0.15, 1 - frac * 0.55);
      dots.push(
        `<circle cx="${x + c * gap}" cy="${rowY}" r="${radius.toFixed(2)}" fill="${BLUE}" opacity="${opacity.toFixed(2)}"/>`,
      );
    }
  }
  return `<g>${dots.join("")}</g>`;
}

// ─── Corner wave-arc flourish (page 1 top-left) ─────────────────────────────

function cornerWaveArcs(): string {
  const rings: string[] = [];
  const ringCount = 15;
  for (let i = 0; i < ringCount; i++) {
    const r = 40 + i * 22;
    const color = i % 3 === 2 ? RULE : BLUE;
    const width = i % 3 === 2 ? 10 : 8;
    const opacity = i % 3 === 2 ? 1 : 0.9 - i * 0.02;
    rings.push(
      `<circle cx="0" cy="0" r="${r}" fill="none" stroke="${color}" stroke-width="${width}" opacity="${Math.max(0.35, opacity).toFixed(2)}"/>`,
    );
  }
  return `<g clip-path="url(#corner-clip)">${rings.join("")}</g>`;
}

// ─── Stamp box (invoice number) ─────────────────────────────────────────────

function stampBox(x: number, y: number, invoiceNumberDisplay: string, pageMarker: string): string {
  const w = 176;
  const h = 76;
  return `<g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${INK}" stroke-width="1" opacity="0.7"/>
    <text x="${x + w / 2}" y="${y + 22}" text-anchor="middle" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">INVOICE N°</text>
    <text x="${x + w / 2}" y="${y + 44}" text-anchor="middle" font-family="${MONO}" font-size="15" letter-spacing="1" fill="${INK}" font-weight="700">${esc(invoiceNumberDisplay)}</text>
    <text x="${x + w / 2}" y="${y + 62}" text-anchor="middle" font-family="${MONO}" font-size="9" letter-spacing="3" fill="${GREY_MUTED}">${esc(pageMarker)}</text>
  </g>`;
}

// ─── Page 1 — Cover ──────────────────────────────────────────────────────────

export function buildInvoicePage1Svg(data: InvoiceRenderData): string {
  const orgName = ellipsize(data.billToName, 34);
  const invoiceNumberDisplay = formatInvoiceNumberDisplay(data.invoiceNumber);
  const coverParagraph = composeCoverParagraph({
    structure: data.structure,
    brandName: data.billToName,
    seats: data.seats,
    perSeat: data.perSeat,
    invoiceDate: data.invoiceDate,
    coverNote: data.coverNote,
  });
  const questionsLine = composeQuestionsLine(data.structure);
  const paragraphLines = wrapText(coverParagraph, 14, 470);
  const questionsLines = wrapText(questionsLine, 14, 470);

  const edgeText = `${data.invoiceNumber.replace(/^RPL-/, "").replace("-", "—")} /// 37.5485°N 122.9886°W /// ${fmtMonYear(data.invoiceDate)}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_W}" height="${PAGE_H}" viewBox="0 0 ${PAGE_W} ${PAGE_H}">
  <defs>
    <clipPath id="corner-clip"><rect x="0" y="0" width="340" height="340"/></clipPath>
  </defs>
  <rect width="${PAGE_W}" height="${PAGE_H}" fill="${BG}"/>

  ${cornerWaveArcs()}

  ${rippleLogo(600, 46, 1.1, INK)}
  ${stampBox(600, 100, invoiceNumberDisplay, "001 / 002")}

  <!-- Three stacked INVOICE headlines -->
  <text x="60" y="392" font-family="${SANS}" font-size="88" font-weight="900" fill="none" stroke="${INK}" stroke-width="2.2" letter-spacing="-2">INVOICE</text>
  <text x="60" y="470" font-family="${SANS}" font-size="88" font-weight="900" fill="none" stroke="${BLUE}" stroke-width="2.2" letter-spacing="-2">INVOICE</text>
  <text x="60" y="548" font-family="${SANS}" font-size="88" font-weight="900" letter-spacing="-2"><tspan fill="${INK}">INV</tspan><tspan fill="${BLUE}">O</tspan><tspan fill="${INK}">ICE</tspan></text>

  ${halftoneBand(60, 590, 730, 4)}

  <text x="60" y="672" font-family="${MONO}" font-size="10" letter-spacing="3" fill="${BLUE}" font-weight="700">A NOTE FROM RIPPLE</text>
  <text x="60" y="700" font-family="${SANS}" font-size="19" font-weight="700" fill="${INK}">Hi ${esc(orgName)} —</text>
  ${textLines(paragraphLines, 60, 726, 20, `font-family="${SANS}" font-size="14" fill="${GREY}"`)}
  ${textLines(questionsLines, 60, 726 + paragraphLines.length * 20 + 20, 20, `font-family="${SANS}" font-size="14" fill="${GREY}"`)}
  <text x="60" y="${726 + paragraphLines.length * 20 + 20 + questionsLines.length * 20 + 18}" font-family="${MONO}" font-size="11" fill="${GREY}">— The Ripple UGC Team</text>

  <!-- Bottom summary strip -->
  <line x1="60" y1="990" x2="790" y2="990" stroke="${INK}" stroke-width="1.4"/>
  <line x1="330" y1="1000" x2="330" y2="1052" stroke="${RULE}" stroke-width="1"/>
  <line x1="560" y1="1000" x2="560" y2="1052" stroke="${RULE}" stroke-width="1"/>

  <text x="60" y="1010" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">PREPARED FOR</text>
  <text x="60" y="1036" font-family="${SANS}" font-size="18" font-weight="700" fill="${INK}">${esc(orgName)}</text>

  <text x="350" y="1010" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">ISSUED</text>
  <text x="350" y="1036" font-family="${MONO}" font-size="17" font-weight="700" fill="${INK}">${fmtDate(data.invoiceDate)}</text>

  <text x="580" y="1010" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">TOTAL DUE</text>
  <text x="580" y="1036" font-family="${MONO}" font-size="17" font-weight="700" fill="${INK}">${fmtMoney(data.total)}</text>

  ${verticalEdgeText(edgeText, PAGE_W - 22, true)}
  ${registrationMarks()}
  <!-- page marker (build report / test anchor) -->
  <text x="0" y="0" opacity="0">PAGE 1 OF 2</text>
</svg>`;
}

// ─── Page 2 — Detail ─────────────────────────────────────────────────────────

export function buildInvoicePage2Svg(data: InvoiceRenderData): string {
  const orgName = ellipsize(data.billToName, 40);
  const invoiceNumberDisplay = formatInvoiceNumberDisplay(data.invoiceNumber);
  const serviceDescriptor = composeServiceDescriptor(data.structure);
  const notesParagraph = composeNotesParagraph({
    structure: data.structure,
    seats: data.seats,
    notes: data.notes,
  });
  const notesLines = wrapText(notesParagraph, 12, 300);
  const paymentLine = composePaymentLine(data.paymentMethods);
  const totalTileCaption = composeTotalTileCaption({
    structure: data.structure,
    seats: data.seats,
    perSeat: data.perSeat,
    periodLabel: data.periodLabel,
    invoiceDate: data.invoiceDate,
  });
  const taxPct = data.subtotal > 0 ? Math.round((data.tax / data.subtotal) * 1000) / 10 : 0;

  const dueDateLabel = data.dueDate ? fmtDate(data.dueDate) : "—";
  const edgeText = `RIPPLE UGC — CREATOR BILLING /// DOC 002—002 /// 37.5485°N 122.9886°W /// ${fmtMonYear(data.invoiceDate)}`;

  // Line-item table rows — dynamic per-item height (title + wrapped
  // description) so multiple/long-description items never collide with the
  // BILL TO block above or the NOTES/totals sections below.
  //
  // The DESCRIPTION column runs from x=60 up to the QTY column (right-
  // aligned at x=470); ITEM_TITLE_MAX_WIDTH leaves a buffer before that so a
  // long title (schema allows up to 200 chars) is ellipsized rather than
  // rendered verbatim past QTY/UNIT PRICE/AMOUNT.
  const ITEM_HEADER_RULE_Y = 624;
  const ITEM_TITLE_FONT_SIZE = 14;
  const ITEM_TITLE_MAX_WIDTH = 380;
  const ITEM_TITLE_MAX_CHARS = maxCharsForWidth(ITEM_TITLE_FONT_SIZE, ITEM_TITLE_MAX_WIDTH);
  let cursor = ITEM_HEADER_RULE_Y + 36; // baseline of first item's title
  const itemRowChunks: string[] = [];
  for (const item of data.lineItems) {
    const descLines = item.description ? wrapText(item.description, 11, 340) : [];
    const titleY = cursor;
    const title = ellipsize(item.title, ITEM_TITLE_MAX_CHARS);
    itemRowChunks.push(`
      <text x="60" y="${titleY}" font-family="${SANS}" font-size="${ITEM_TITLE_FONT_SIZE}" font-weight="700" fill="${INK}">${esc(title)}</text>
      ${textLines(descLines, 60, titleY + 16, 14, `font-family="${SANS}" font-size="11" fill="${GREY}"`)}
      <text x="470" y="${titleY}" text-anchor="end" font-family="${MONO}" font-size="13" fill="${INK}">${item.quantity % 1 === 0 ? item.quantity.toFixed(0) : item.quantity}</text>
      <text x="620" y="${titleY}" text-anchor="end" font-family="${MONO}" font-size="13" fill="${INK}">${fmtMoney(item.unitAmount)}</text>
      <text x="790" y="${titleY}" text-anchor="end" font-family="${MONO}" font-size="13" font-weight="700" fill="${INK}">${fmtMoney(item.amount)}</text>`);
    cursor += 34 + descLines.length * 14 + 14;
  }
  const itemRows = itemRowChunks.join("\n");
  const tableBottom = cursor - 4;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_W}" height="${PAGE_H}" viewBox="0 0 ${PAGE_W} ${PAGE_H}">
  <rect width="${PAGE_W}" height="${PAGE_H}" fill="${BG}"/>

  <rect x="0" y="0" width="350" height="180" fill="${LIGHT_GREY}"/>
  ${rippleLogo(50, 66, 1.1, INK)}
  ${stampBox(600, 60, invoiceNumberDisplay, "002 / 002")}

  <text x="60" y="290" font-family="${SANS}" font-size="70" font-weight="900" fill="${INK}" letter-spacing="-2">INVOICE</text>
  ${halftoneBand(60, 320, 730, 4)}

  <!-- Meta table -->
  <line x1="60" y1="400" x2="790" y2="400" stroke="${INK}" stroke-width="1.2"/>
  <line x1="250" y1="410" x2="250" y2="450" stroke="${RULE}" stroke-width="1"/>
  <line x1="440" y1="410" x2="440" y2="450" stroke="${RULE}" stroke-width="1"/>
  <line x1="630" y1="410" x2="630" y2="450" stroke="${RULE}" stroke-width="1"/>
  <line x1="60" y1="458" x2="790" y2="458" stroke="${INK}" stroke-width="1.2"/>

  <text x="60" y="420" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">ISSUE DATE</text>
  <text x="60" y="440" font-family="${MONO}" font-size="15" font-weight="700" fill="${INK}">${fmtDate(data.invoiceDate)}</text>

  <text x="266" y="420" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">DUE DATE</text>
  <text x="266" y="440" font-family="${MONO}" font-size="15" font-weight="700" fill="${INK}">${dueDateLabel}</text>

  <text x="456" y="420" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">TERMS</text>
  <text x="456" y="440" font-family="${MONO}" font-size="15" font-weight="700" fill="${INK}">${esc(data.terms.toUpperCase())}</text>

  <text x="646" y="420" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">CURRENCY</text>
  <text x="646" y="440" font-family="${MONO}" font-size="15" font-weight="700" fill="${INK}">${esc(data.currency)} ($)</text>

  <!-- FROM / BILL TO -->
  <text x="60" y="482" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">FROM</text>
  <text x="60" y="504" font-family="${SANS}" font-size="16" font-weight="700" fill="${INK}">Ripple UGC</text>
  <text x="60" y="524" font-family="${SANS}" font-size="12" fill="${GREY}">billing@rippleugc.com</text>
  <text x="60" y="542" font-family="${SANS}" font-size="12" fill="${GREY}">rippleugc.com</text>

  <text x="450" y="482" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">BILL TO</text>
  <text x="450" y="504" font-family="${SANS}" font-size="16" font-weight="700" fill="${INK}">${esc(orgName)}</text>
  <text x="450" y="524" font-family="${SANS}" font-size="12" fill="${GREY}">Accounts Payable</text>
  <text x="450" y="542" font-family="${SANS}" font-size="12" fill="${GREY}">${esc(data.billToLine ?? serviceDescriptor)}</text>

  <!-- Line-item table -->
  <line x1="60" y1="${ITEM_HEADER_RULE_Y}" x2="790" y2="${ITEM_HEADER_RULE_Y}" stroke="${INK}" stroke-width="1.4"/>
  <text x="60" y="${ITEM_HEADER_RULE_Y - 12}" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">DESCRIPTION</text>
  <text x="470" y="${ITEM_HEADER_RULE_Y - 12}" text-anchor="end" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">QTY</text>
  <text x="620" y="${ITEM_HEADER_RULE_Y - 12}" text-anchor="end" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">UNIT PRICE</text>
  <text x="790" y="${ITEM_HEADER_RULE_Y - 12}" text-anchor="end" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">AMOUNT</text>

  ${itemRows}
  <line x1="60" y1="${tableBottom}" x2="790" y2="${tableBottom}" stroke="${RULE}" stroke-width="1"/>

  <!-- NOTES / PAYMENT (left column) -->
  <text x="60" y="${tableBottom + 40}" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">NOTES</text>
  ${textLines(notesLines, 60, tableBottom + 60, 17, `font-family="${SANS}" font-size="12" fill="${GREY}"`)}

  <text x="60" y="${tableBottom + 60 + notesLines.length * 17 + 26}" font-family="${MONO}" font-size="9" letter-spacing="2.5" fill="${BLUE}" font-weight="700">PAYMENT</text>
  <text x="60" y="${tableBottom + 60 + notesLines.length * 17 + 46}" font-family="${SANS}" font-size="12" fill="${GREY}">${esc(paymentLine)}</text>
  <text x="60" y="${tableBottom + 60 + notesLines.length * 17 + 64}" font-family="${SANS}" font-size="12" fill="${GREY}">Transfer details available on request.</text>
  <text x="60" y="${tableBottom + 60 + notesLines.length * 17 + 82}" font-family="${SANS}" font-size="12" fill="${GREY}">Reference: ${esc(invoiceNumberDisplay)}</text>

  <!-- Subtotal / tax / total tile (right column) -->
  <line x1="450" y1="${tableBottom + 30}" x2="790" y2="${tableBottom + 30}" stroke="${RULE}" stroke-width="1"/>
  <text x="450" y="${tableBottom + 24}" font-family="${SANS}" font-size="13" fill="${GREY}">Subtotal</text>
  <text x="790" y="${tableBottom + 24}" text-anchor="end" font-family="${MONO}" font-size="13" fill="${INK}">${fmtMoney(data.subtotal)}</text>

  <line x1="450" y1="${tableBottom + 60}" x2="790" y2="${tableBottom + 60}" stroke="${RULE}" stroke-width="1"/>
  <text x="450" y="${tableBottom + 54}" font-family="${SANS}" font-size="13" fill="${GREY}">Tax (${taxPct}%)</text>
  <text x="790" y="${tableBottom + 54}" text-anchor="end" font-family="${MONO}" font-size="13" fill="${INK}">${fmtMoney(data.tax)}</text>

  <rect x="450" y="${tableBottom + 76}" width="340" height="130" fill="${BLUE}"/>
  <g clip-path="url(#tile-clip-${tableBottom})">
    <defs><clipPath id="tile-clip-${tableBottom}"><rect x="450" y="${tableBottom + 76}" width="340" height="130"/></clipPath></defs>
    ${halftoneBand(700, tableBottom + 92, 90, 4).replace(new RegExp(BLUE, "g"), "#FFFFFF")}
  </g>
  <text x="474" y="${tableBottom + 104}" font-family="${MONO}" font-size="10" letter-spacing="2" fill="#EAF1FF">TOTAL DUE — ${fmtDate(data.invoiceDate)}</text>
  <text x="474" y="${tableBottom + 148}" font-family="${SANS}" font-size="34" font-weight="800" fill="#FFFFFF">${fmtMoney(data.total)}</text>
  <text x="474" y="${tableBottom + 180}" font-family="${MONO}" font-size="10" letter-spacing="1.5" fill="#EAF1FF">${esc(totalTileCaption)}</text>

  <!-- Footer band -->
  <rect x="0" y="${PAGE_H - 130}" width="${PAGE_W}" height="130" fill="${BLUE}"/>
  <text x="60" y="${PAGE_H - 68}" font-family="${SANS}" font-size="30" font-weight="800" font-style="italic" fill="#FFFFFF">Thank you.</text>
  <text x="60" y="${PAGE_H - 42}" font-family="${MONO}" font-size="10" letter-spacing="2.5" fill="#DCE8FF">RIPPLE UGC /// MAKE WAVES</text>
  <g transform="translate(700 ${PAGE_H - 100})" opacity="0.85">
    <path d="M 0 60 A 60 60 0 0 1 120 60" fill="none" stroke="#FFFFFF" stroke-width="5"/>
    <path d="M 15 60 A 45 45 0 0 1 105 60" fill="none" stroke="#FFFFFF" stroke-width="5" opacity="0.7"/>
    <path d="M 30 60 A 30 30 0 0 1 90 60" fill="none" stroke="#FFFFFF" stroke-width="5" opacity="0.5"/>
  </g>

  <text x="16" y="0" transform="translate(16 ${PAGE_H - 60}) rotate(-90)" font-family="${MONO}" font-size="8" letter-spacing="2.5" fill="${GREY_MUTED}">${esc(edgeText)}</text>
  ${registrationMarks()}
  <text x="0" y="0" opacity="0">PAGE 2 OF 2</text>
</svg>`;
}

export const __invoiceSvgInternals = {
  wrapText,
  ellipsize,
  maxCharsForWidth,
  fmtMoney,
  fmtDate,
  fmtMonYear,
};
