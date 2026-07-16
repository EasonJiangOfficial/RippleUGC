/**
 * SVG -> PNG (resvg) -> 2-page PDF (pdf-lib) assembly for the admin invoice.
 *
 * Rasterizing to PNG and embedding as an image (rather than emitting vector
 * PDF text) trades away selectable/searchable text for pixel-perfect parity
 * with the reference design's exact SVG layout — see CONCERNS in the build
 * report. Each page renders at RENDER_WIDTH_PX (~300dpi for US Letter) so
 * the PDF prints crisp.
 */
import { Resvg } from "@resvg/resvg-js";
import { PDFDocument } from "pdf-lib";
import { INVOICE_SANS_FAMILY, loadInvoiceFontFiles } from "@/lib/invoice/invoice-fonts";
import {
  PAGE_H,
  PAGE_W,
  buildInvoicePage1Svg,
  buildInvoicePage2Svg,
} from "@/lib/invoice/invoice-svg";
import type { InvoiceRenderData } from "@/lib/invoice/invoice-types";

/** ~300dpi at 8.5in width. */
export const RENDER_WIDTH_PX = 2550;
export const RENDER_HEIGHT_PX = Math.round((RENDER_WIDTH_PX * PAGE_H) / PAGE_W);

/** US Letter in PDF points (72pt/in). */
const LETTER_WIDTH_PT = 612;
const LETTER_HEIGHT_PT = 792;

async function renderSvgToPng(svg: string, fontFiles: readonly string[]): Promise<Buffer> {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: RENDER_WIDTH_PX },
    font: {
      fontFiles: [...fontFiles],
      loadSystemFonts: false,
      defaultFontFamily: INVOICE_SANS_FAMILY,
    },
  });
  return Buffer.from(resvg.render().asPng());
}

export interface InvoicePagePngs {
  page1Png: Buffer;
  page2Png: Buffer;
}

/** Renders both invoice pages to PNG bytes. Exported separately from the PDF
 *  assembly so the visual-fidelity script (and tests) can inspect the raw
 *  rasterized pages without paying for pdf-lib embedding. */
export async function renderInvoicePagePngs(data: InvoiceRenderData): Promise<InvoicePagePngs> {
  const fontFiles = await loadInvoiceFontFiles();
  const svg1 = buildInvoicePage1Svg(data);
  const svg2 = buildInvoicePage2Svg(data);
  const [page1Png, page2Png] = await Promise.all([
    renderSvgToPng(svg1, fontFiles),
    renderSvgToPng(svg2, fontFiles),
  ]);
  return { page1Png, page2Png };
}

/** Assembles the two rendered PNG pages into a single 2-page US-Letter PDF. */
export async function renderInvoicePdf(data: InvoiceRenderData): Promise<Buffer> {
  const { page1Png, page2Png } = await renderInvoicePagePngs(data);
  const pdfDoc = await PDFDocument.create();
  for (const png of [page1Png, page2Png]) {
    const image = await pdfDoc.embedPng(png);
    const page = pdfDoc.addPage([LETTER_WIDTH_PT, LETTER_HEIGHT_PT]);
    page.drawImage(image, {
      x: 0,
      y: 0,
      width: LETTER_WIDTH_PT,
      height: LETTER_HEIGHT_PT,
    });
  }
  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}
