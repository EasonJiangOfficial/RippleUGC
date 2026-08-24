/**
 * dealgap.mjs — MEASURE the dead space inside the UGC deal page's Revenue
 * Tracking card.
 *
 * Same job as the sibling settingsgap.mjs, pointed at
 * `/review/harness/deal-revenue-gap` (no auth, no database, /api/finances
 * stubbed at the network) so a BEFORE run and an AFTER run diff as NUMBERS
 * rather than as impressions. For each capture it prints ONE JSON object plus
 * a full-page screenshot.
 *
 * Env:
 *   PORT      dev-server port (default 3512)
 *   TAG       screenshot filename prefix + summary label (default "after")
 *   ROUTE     harness route (default "deal-revenue-gap"). A BEFORE run points
 *             this at a throwaway replica of the previous layout — see the PR.
 *   MODES     default "view,edit"          — pay form read-only vs its tall edit state
 *   EARNINGS  default "empty,some"         — summary column with/without rows
 *   THEMES    default "light,dark"
 *   WIDTHS    default "1440,390"
 *   OUT       screenshot dir (default e2e/visual/screenshots — *.png-ignored)
 *
 * Screenshots: <OUT>/<TAG>-<mode>-<earnings>-<theme>-<width>.png
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT ?? "3512";
const BASE = `http://localhost:${PORT}`;
const TAG = process.env.TAG ?? "after";
const ROUTE = process.env.ROUTE ?? "deal-revenue-gap";
const OUT = process.env.OUT ?? path.resolve(HERE, "../screenshots");
const CHROMIUM = "/Applications/Chromium.app/Contents/MacOS/Chromium";

const MODES = (process.env.MODES ?? "view,edit").split(",");
const EARNINGS = (process.env.EARNINGS ?? "empty,some").split(",");
const THEMES = (process.env.THEMES ?? "light,dark").split(",");
const WIDTHS = (process.env.WIDTHS ?? "1440,390").split(",").map(Number);

/** The body background each theme must actually paint, from globals.css. */
const EXPECTED_BG = { dark: [8, 9, 10], light: [247, 247, 245] };

function parseRgb(s) {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(s ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function bgMatches(actual, theme) {
  const got = parseRgb(actual);
  const want = EXPECTED_BG[theme];
  if (!got || !want) return false;
  return got.every((v, i) => Math.abs(v - want[i]) <= 4);
}

mkdirSync(OUT, { recursive: true });

/**
 * Runs IN THE PAGE. Container is the Revenue Tracking card itself, because
 * that is the box the owner is looking at — a document-level measurement would
 * be diluted by the rest of the page, and `overflow-x-auto` panels make
 * document-level checks lie anyway.
 *
 * Boxes are the card's LEAF content blocks: a grid or a `space-y-*` stack is
 * descended into rather than counted, since counting a wrapper would cover —
 * and therefore hide — the exact empty space this tool exists to measure. The
 * depth cap is 4 deliberately: at 3 the pay form's own lane groups counted as
 * ONE solid box and the whitespace INSIDE it was invisible to the sweep.
 */
const MEASURE = () => {
  const card = document.querySelector('[data-testid="revenue-tracking-card"]');
  if (!card) return { error: "no revenue card" };
  const cbox = card.getBoundingClientRect();
  const rel = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round((r.left - cbox.left) * 10) / 10,
      y: Math.round((r.top - cbox.top) * 10) / 10,
      w: Math.round(r.width * 10) / 10,
      h: Math.round(r.height * 10) / 10,
    };
  };
  const label = (el) =>
    (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);

  const boxes = [];
  const walk = (el, depth) => {
    for (const child of el.children) {
      const cs = getComputedStyle(child);
      if (cs.display === "none") continue;
      const r = child.getBoundingClientRect();
      if (r.height === 0 || r.width === 0) continue;
      const isGrid = cs.display === "grid";
      const isStack =
        typeof child.className === "string" && /(^|\s)space-y-/.test(child.className);
      if (depth < 4 && (isGrid || isStack) && child.children.length > 0) {
        walk(child, depth + 1);
        continue;
      }
      const b = rel(child);
      b.label = label(child);
      boxes.push(b);
    }
  };
  walk(card, 0);

  const W = Math.round(cbox.width * 10) / 10;
  const H = Math.round(card.scrollHeight * 10) / 10;

  // ── largest axis-aligned empty rectangle inside the card ─────────────────
  // ponytail: same O(n^4) candidate-edge sweep as settingsgap.mjs — a handful
  // of boxes here, so it is microseconds. Ceiling ~60 boxes.
  const xs = [...new Set([0, W, ...boxes.flatMap((c) => [c.x, c.x + c.w])])].sort(
    (a, b) => a - b,
  );
  const ys = [...new Set([0, H, ...boxes.flatMap((c) => [c.y, c.y + c.h])])].sort(
    (a, b) => a - b,
  );
  const EPS = 0.5;
  let best = { area: 0, x: 0, y: 0, w: 0, h: 0 };
  for (let i = 0; i < xs.length - 1; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      const x1 = xs[i], x2 = xs[j];
      if (x2 - x1 <= EPS) continue;
      for (let k = 0; k < ys.length - 1; k++) {
        for (let l = k + 1; l < ys.length; l++) {
          const y1 = ys[k], y2 = ys[l];
          const area = (x2 - x1) * (y2 - y1);
          if (y2 - y1 <= EPS || area <= best.area) continue;
          let hit = false;
          for (const c of boxes) {
            if (
              c.x < x2 - EPS &&
              c.x + c.w > x1 + EPS &&
              c.y < y2 - EPS &&
              c.y + c.h > y1 + EPS
            ) {
              hit = true;
              break;
            }
          }
          if (!hit)
            best = {
              area: Math.round(area),
              x: x1,
              y: y1,
              w: Math.round((x2 - x1) * 10) / 10,
              h: Math.round((y2 - y1) * 10) / 10,
            };
        }
      }
    }
  }

  // The 2-up row's own answer: how far apart the two columns END. That spread
  // IS the dead space the owner reported, independent of the rectangle sweep.
  const grid = card.querySelector('[data-testid="revenue-grid"]');
  let columnSpread = null;
  if (grid) {
    const g = grid.getBoundingClientRect();
    const kids = [...grid.children].filter(
      (k) => getComputedStyle(k).display !== "none" && k.getBoundingClientRect().height > 0,
    );
    const byX = new Map();
    for (const k of kids) {
      const r = k.getBoundingClientRect();
      const key = Math.round(r.left);
      byX.set(key, Math.max(byX.get(key) ?? 0, r.bottom));
    }
    const bottoms = [...byX.entries()].sort((a, b) => a[0] - b[0]).map(([x, b]) => ({
      x: Math.round(x - g.left),
      bottom: Math.round((b - g.top) * 10) / 10,
    }));
    columnSpread = {
      columns: bottoms.length,
      bottoms,
      spread:
        bottoms.length > 1
          ? Math.round(
              (Math.max(...bottoms.map((b) => b.bottom)) -
                Math.min(...bottoms.map((b) => b.bottom))) * 10,
            ) / 10
          : 0,
    };
  }

  const boxArea = boxes.reduce((s, c) => s + c.w * c.h, 0);
  return {
    cardWidth: W,
    cardHeight: H,
    boxCount: boxes.length,
    largestEmptyRect: best,
    totalEmptyArea: Math.round(W * H - boxArea),
    columnSpread,
    boxes: boxes.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h, label: b.label })),
  };
};

/** A believable /api/finances payload so the income outlook has real height. */
const FINANCES_STUB = {
  summary: { totalEarned: 374.5 },
  projection: {
    byCampaign: [
      {
        campaignId: "harness-deal",
        maxPosts: 30,
        basePayPerPost: 25,
        projected: 750,
      },
    ],
  },
};

const browser = await chromium.launch({ executablePath: CHROMIUM });
const summary = [];

for (const mode of MODES) {
  for (const earnings of EARNINGS) {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        const ctx = await browser.newContext({
          viewport: { width, height: 1000 },
          deviceScaleFactor: 1,
        });
        // BEFORE first paint — a post-load classList flip is silently reverted
        // by ThemeProvider, which is how "dark" screenshots come out light.
        await ctx.addInitScript((t) => {
          try {
            localStorage.setItem("theme", t);
          } catch {}
        }, theme);
        await ctx.route("**/api/finances*", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(FINANCES_STUB),
          }),
        );
        const page = await ctx.newPage();

        const url = `${BASE}/review/harness/${ROUTE}?mode=${mode}&earnings=${earnings}`;
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page
          .waitForSelector('[data-testid="revenue-tracking-card"]', { timeout: 20000 })
          .catch(() => {});
        await page.waitForTimeout(2000);

        const themeInfo = await page.evaluate(() => ({
          dark: document.documentElement.classList.contains("dark"),
          bg: getComputedStyle(document.body).backgroundColor,
        }));
        const themeOk =
          themeInfo.dark === (theme === "dark") && bgMatches(themeInfo.bg, theme);
        if (!themeOk) {
          console.log(
            `THEME-ASSERT-FAIL ${mode}/${earnings}/${theme}/${width} ` +
              `dark=${themeInfo.dark} bg=${themeInfo.bg} — CAPTURE UNUSABLE`,
          );
        }

        const m = await page.evaluate(MEASURE);
        const file = path.join(OUT, `${TAG}-${mode}-${earnings}-${theme}-${width}.png`);
        await page.screenshot({ path: file, fullPage: true });

        const record = {
          mode,
          earnings,
          theme,
          width,
          themeOk,
          themeClassDark: themeInfo.dark,
          bodyBg: themeInfo.bg,
          screenshot: file,
          ...m,
        };
        console.log(JSON.stringify(record));
        summary.push(record);
        await ctx.close();
      }
    }
  }
}
await browser.close();

console.log("\n=== SUMMARY (" + TAG + " / " + ROUTE + ") ===");
console.log(
  "mode  earnings theme width  cardH   largestEmptyRect(area @ w x h)        totalEmpty  colSpread",
);
for (const r of summary) {
  const ler = r.largestEmptyRect ?? { area: 0, w: 0, h: 0, y: 0 };
  console.log(
    [
      String(r.mode).padEnd(5),
      String(r.earnings).padEnd(8),
      String(r.theme).padEnd(5),
      String(r.width).padEnd(6),
      String(r.cardHeight ?? "-").padEnd(7),
      `${String(ler.area).padStart(8)} @ ${ler.w}x${ler.h} y=${ler.y}`.padEnd(38),
      String(r.totalEmptyArea ?? "-").padEnd(11),
      r.columnSpread ? `${r.columnSpread.spread}px (${r.columnSpread.columns} col)` : "-",
      r.themeOk ? "" : "  <<THEME-ASSERT-FAIL",
    ].join(" "),
  );
}
