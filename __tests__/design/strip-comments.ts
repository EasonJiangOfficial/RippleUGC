/**
 * Blank out `//` and block comments while preserving offsets and line count.
 *
 * Shared by the design/source guards. Comments have outranked real code in this
 * repo more than once: a class name mentioned in prose must never satisfy — or
 * trip — a guard that greps source. Offsets are preserved so callers can still
 * map a match back to its line number and slice the surrounding literal.
 */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i];
    if (quote) {
      if (c === "\\") {
        out += "  ";
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      out += c;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i += 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let j = src.indexOf("*/", i + 2);
      j = j === -1 ? src.length : j + 2;
      out += src.slice(i, j).replace(/[^\n]/g, " ");
      i = j;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      let j = src.indexOf("\n", i);
      j = j === -1 ? src.length : j;
      out += " ".repeat(j - i);
      i = j;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}
