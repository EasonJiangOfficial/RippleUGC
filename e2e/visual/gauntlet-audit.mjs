// Adversarial DOM audit + screenshot. Reads real computed styles, so it cannot
// be fooled by a class that compiled to nothing.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const BASE = "http://localhost:3477";
const OUT = process.env.OUT ?? "/tmp/gaudit";
mkdirSync(OUT, { recursive: true });
const SURFACES = JSON.parse(process.env.SURFACES);
const THEMES = (process.env.THEMES ?? "light,dark").split(",");
const VIEWPORTS = (process.env.VIEWPORTS ?? "1440,390").split(",").map(Number);
const SHOT = process.env.SHOT !== "0";

const AUDIT = () => {
  const px = (v) => parseFloat(v) || 0;
  const parse = (c) => {
    const m = String(c).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1]; return (hi + 0.05) / (lo + 0.05); };
  const effBg = (el) => {
    let n = el, acc = null;
    while (n && n !== document.documentElement.parentNode) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) { acc = acc ? over(acc, c) : c; if (acc.a >= 0.999) return acc; }
      n = n.parentElement;
    }
    const page = parse(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
    return acc ? over(acc, page) : page;
  };
  const sel = (el) => {
    const id = el.id ? `#${el.id}` : "";
    const cls = typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 4).join(".") : "";
    return `${el.tagName.toLowerCase()}${id}${cls}`.slice(0, 150);
  };
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && px(cs.opacity) > 0.05;
  };

  const out = { hscroll: null, weights: [], radii: [], shadows: [], contrast: [], tiny: [], filledAccent: [], gradients: [], spin: [] };
  const de = document.documentElement;
  if (de.scrollWidth > de.clientWidth + 1) {
    const culprits = [];
    for (const el of document.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.right > de.clientWidth + 2 && r.width > 8 && vis(el)) culprits.push({ sel: sel(el), right: Math.round(r.right), w: Math.round(r.width) });
    }
    culprits.sort((a, b) => b.right - a.right);
    out.hscroll = { scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, culprits: culprits.slice(0, 6) };
  }

  const accents = [];
  for (const el of document.querySelectorAll("body *")) {
    if (!vis(el)) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight * 3) continue;

    const w = parseInt(cs.fontWeight, 10);
    if (w > 590) out.weights.push({ sel: sel(el), w, text: (el.textContent || "").trim().slice(0, 40) });

    for (const k of ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius"]) {
      const v = px(cs[k]);
      if (v > 12.5 && v < 900 && r.width > 60 && r.height > 40) { out.radii.push({ sel: sel(el), r: v, w: Math.round(r.width), h: Math.round(r.height) }); break; }
    }

    if (cs.boxShadow && cs.boxShadow !== "none" && !/inset/.test(cs.boxShadow)) {
      const fixed = cs.position === "fixed" || cs.position === "absolute" || px(cs.zIndex) > 10;
      const blur = parseFloat((cs.boxShadow.match(/(-?[\d.]+)px\s+(-?[\d.]+)px\s+([\d.]+)px/) || [])[3] || 0);
      if (!fixed && blur > 2) out.shadows.push({ sel: sel(el), shadow: cs.boxShadow.slice(0, 90), pos: cs.position });
    }

    if (/gradient/.test(cs.backgroundImage)) out.gradients.push({ sel: sel(el), bg: cs.backgroundImage.slice(0, 110) });
    if (/spin/.test(cs.animationName)) out.spin.push({ sel: sel(el), anim: cs.animationName });

    // Filled accent = a solid blue-ish background block big enough to read as a button/plate.
    const bg = parse(cs.backgroundColor);
    if (bg && bg.a > 0.7 && r.width >= 40 && r.height >= 20 && r.top < innerHeight && r.bottom > 0) {
      const max = Math.max(bg.r, bg.g, bg.b), min = Math.min(bg.r, bg.g, bg.b);
      const sat = max === 0 ? 0 : (max - min) / max;
      if (sat > 0.35 && bg.b === max && bg.b > 120) accents.push({ sel: sel(el), bg: cs.backgroundColor, w: Math.round(r.width), h: Math.round(r.height), text: (el.textContent || "").trim().slice(0, 30) });
    }

    // Text contrast: leaf nodes with real text only.
    const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
    if (own.length && r.top < innerHeight * 2) {
      const fg = parse(cs.color);
      if (fg && fg.a > 0.05) {
        const b = effBg(el);
        const c = ratio(over(fg, b), b);
        const fs = px(cs.fontSize);
        const large = fs >= 24 || (fs >= 18.66 && w >= 700);
        const floor = large ? 3 : 4.5;
        if (c < floor) out.contrast.push({ sel: sel(el), ratio: +c.toFixed(2), floor, fs, color: cs.color, bg: `rgb(${Math.round(b.r)},${Math.round(b.g)},${Math.round(b.b)})`, text: own.map((n) => n.textContent.trim()).join(" ").slice(0, 45) });
      }
    }

    // Touch targets (mobile only, caller filters).
    const tag = el.tagName;
    const clickable = tag === "BUTTON" || tag === "A" || (tag === "INPUT" && /button|submit|checkbox|radio/.test(el.type)) || el.getAttribute("role") === "button" || el.getAttribute("role") === "tab" || el.getAttribute("role") === "switch";
    if (clickable && r.top < innerHeight * 2 && (r.height < 44 || r.width < 24)) {
      out.tiny.push({ sel: sel(el), w: Math.round(r.width), h: Math.round(r.height), text: (el.textContent || "").trim().slice(0, 30) });
    }
  }
  // Dedupe accents that are nested (a filled button inside a filled wrapper counts once).
  out.filledAccent = accents.filter((a, i) => !accents.some((b, j) => j !== i && b.sel !== a.sel && a.sel.startsWith(b.sel.split(".")[0]) && b.w > a.w && b.h > a.h && false));
  out.filledAccent = accents;
  const seen = new Set();
  const dedupe = (arr, key) => arr.filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; });
  out.weights = dedupe(out.weights, (x) => "w" + x.sel + x.w);
  out.radii = dedupe(out.radii, (x) => "r" + x.sel + x.r);
  out.shadows = dedupe(out.shadows, (x) => "s" + x.sel);
  out.gradients = dedupe(out.gradients, (x) => "g" + x.sel);
  out.contrast = dedupe(out.contrast, (x) => "c" + x.sel + x.ratio);
  out.tiny = dedupe(out.tiny, (x) => "t" + x.sel + x.h);
  return out;
};

const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
const report = [];
for (const s of SURFACES) {
  for (const theme of THEMES) {
    for (const vw of VIEWPORTS) {
      const ctx = await b.newContext({
        viewport: { width: vw, height: vw === 390 ? 844 : 1000 },
        storageState: s.state ?? process.env.STATE ?? "/tmp/shot-state/e2e_test_example_com.json",
        deviceScaleFactor: 1,
        isMobile: vw === 390,
        hasTouch: vw === 390,
      });
      await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme);
      const p = await ctx.newPage();
      const errs = [];
      p.on("pageerror", (e) => errs.push(String(e).slice(0, 120)));
      let status = 0;
      try {
        const r = await p.goto(`${BASE}${s.path}`, { waitUntil: "domcontentloaded", timeout: 45000 });
        status = r ? r.status() : 0;
        await p.waitForTimeout(s.settleMs ?? 3500);
      } catch (e) { report.push({ slug: s.slug, path: s.path, theme, vw, fatal: String(e).slice(0, 140) }); await ctx.close(); continue; }
      const meta = await p.evaluate(() => ({
        dark: document.documentElement.classList.contains("dark"),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        url: location.pathname,
        crash: /Application error|Internal Server Error|Unhandled Runtime|This page could not be found/.test(document.body.innerText || ""),
        textLen: (document.body.innerText || "").trim().length,
      }));
      const audit = await p.evaluate(AUDIT);
      if (SHOT) {
        const f = path.join(OUT, `${s.slug}--${theme}-${vw}.png`);
        await p.screenshot({ path: f, fullPage: vw === 390 ? false : false });
      }
      report.push({ slug: s.slug, path: s.path, theme, vw, status, ...meta, themeOK: meta.dark === (theme === "dark"), errs: errs.slice(0, 3), audit });
      await ctx.close();
    }
  }
  console.log("done", s.slug);
}
await b.close();
writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 1));
console.log("REPORT", path.join(OUT, "report.json"));
