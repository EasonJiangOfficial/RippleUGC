/**
 * settingsgap.mjs — MEASURE the dead space on the Settings page.
 *
 * Drives `/review/harness/settings-facets` (no auth, no database, stubbed
 * transport) across facet x variant x theme x width, and for each capture
 * prints ONE JSON object plus a full-page screenshot, so a BEFORE run and an
 * AFTER run diff as numbers rather than as impressions.
 *
 * Env:
 *   PORT      dev-server port (required in practice; default 3512)
 *   TAG       screenshot filename prefix (default "after")
 *   FACETS    default "creator,community,brand"
 *   VARIANTS  default "default"
 *   THEMES    default "light,dark"
 *   WIDTHS    default "1440,390"
 *   OUT       screenshot dir (default e2e/visual/screenshots — *.png-ignored)
 *
 * Screenshots: <OUT>/<TAG>-<facet>-<variant>-<theme>-<width>.png
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT ?? "3512";
const BASE = `http://localhost:${PORT}`;
const TAG = process.env.TAG ?? "after";
const OUT = process.env.OUT ?? path.resolve(HERE, "../screenshots");
const CHROMIUM = "/Applications/Chromium.app/Contents/MacOS/Chromium";

const FACETS = (process.env.FACETS ?? "creator,community,brand").split(",");
const VARIANTS = (process.env.VARIANTS ?? "default").split(",");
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
  // A few units of tolerance: color-mix and sub-pixel compositing round.
  return got.every((v, i) => Math.abs(v - want[i]) <= 4);
}

mkdirSync(OUT, { recursive: true });

/**
 * Runs IN THE PAGE. Walks the settings container the way
 * components/settings/SettingsLayout.tsx builds it — a `space-y-*` stack whose
 * children are each either a single full-width card, a `grid` row
 * (SettingsPair), a wrapping `flex` row (SettingsShareRow) or a CSS
 * multi-column packing group (SettingsColumns) — and returns the top-level
 * card boxes plus a per-row breakdown.
 *
 * All four group kinds are recognised deliberately: the layout is being
 * changed under this measurement, and a walker that only knows the OLD
 * wrappers would silently collapse a packing group into one giant "card" and
 * report a fake zero-gap result.
 */
const MEASURE = () => {
  const container = document.querySelector('[data-testid="settings-page"]');
  if (!container) return { error: "no settings container" };
  const cbox = container.getBoundingClientRect();
  const rel = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round((r.left - cbox.left) * 10) / 10,
      y: Math.round((r.top - cbox.top + window.scrollY) * 10) / 10,
      w: Math.round(r.width * 10) / 10,
      h: Math.round(r.height * 10) / 10,
    };
  };
  const label = (el) =>
    (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 44);

  const rows = [];
  const cards = [];

  /** A stack is any element whose children are laid out one per line. */
  const walkStack = (stack, depth) => {
    for (const child of stack.children) {
      const cs = getComputedStyle(child);
      if (cs.display === "none" || child.getBoundingClientRect().height === 0)
        continue;
      const isGridRow = cs.display === "grid";
      const isShareRow = cs.display === "flex" && cs.flexWrap === "wrap";
      // SettingsColumns — a CSS multi-column flow. `columnCount` is "auto"
      // when there is no column rule, and "1" for the mobile single column.
      const colCount = Number(cs.columnCount);
      const isColumnGroup = Number.isFinite(colCount) && colCount >= 1;
      // A nested SettingsStack (e.g. data-testid="settings-copy-card-stack").
      const isNestedStack =
        depth < 3 &&
        !isGridRow &&
        !isShareRow &&
        !isColumnGroup &&
        child.className &&
        typeof child.className === "string" &&
        /(^|\s)space-y-/.test(child.className);

      if (isNestedStack) {
        walkStack(child, depth + 1);
        continue;
      }
      if (isGridRow || isShareRow || isColumnGroup) {
        // ONLY the children go into `cards`. The wrapper's own box spans the
        // whole group, so counting it would cover — and therefore hide — the
        // exact empty space this tool exists to measure.
        const kids = [...child.children].filter(
          (k) =>
            getComputedStyle(k).display !== "none" &&
            k.getBoundingClientRect().height > 0,
        );
        if (kids.length === 0) continue;
        const boxes = kids.map(rel);
        boxes.forEach((b, i) => (b.label = label(kids[i])));
        cards.push(...boxes);
        rows.push({
          kind: isGridRow
            ? "pair(grid)"
            : isShareRow
              ? "share(flex)"
              : `columns(${cs.columnCount})`,
          align: cs.alignItems,
          maxH: Math.max(...boxes.map((b) => b.h)),
          minH: Math.min(...boxes.map((b) => b.h)),
          ragged: Math.round((Math.max(...boxes.map((b) => b.h)) -
            Math.min(...boxes.map((b) => b.h))) * 10) / 10,
          // For a column flow the per-child height spread means nothing (the
          // cards were never level to begin with). The number that matters is
          // how far apart the COLUMNS end — that IS the dead space. Group the
          // boxes by their x origin and compare each column's lowest bottom.
          columnBottoms: (() => {
            const byX = new Map();
            for (const b of boxes) {
              const k = Math.round(b.x);
              byX.set(k, Math.max(byX.get(k) ?? 0, b.y + b.h));
            }
            const bottoms = [...byX.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(([x, bottom]) => ({ x, bottom: Math.round(bottom * 10) / 10 }));
            const spread =
              bottoms.length > 1
                ? Math.max(...bottoms.map((b) => b.bottom)) -
                  Math.min(...bottoms.map((b) => b.bottom))
                : 0;
            return { bottoms, spread: Math.round(spread * 10) / 10 };
          })(),
          children: boxes.map((b) => ({ h: b.h, w: b.w, x: b.x, y: b.y, label: b.label })),
        });
      } else {
        const b = rel(child);
        b.label = label(child);
        cards.push(b);
        rows.push({
          kind: "full",
          align: cs.alignItems,
          maxH: b.h,
          minH: b.h,
          ragged: 0,
          children: [{ h: b.h, w: b.w, label: b.label }],
        });
      }
    }
  };

  // The facet component's own root IS the stack; the container holds it alone.
  const root = container.firstElementChild;
  if (root) walkStack(root, 0);

  const W = Math.round(cbox.width * 10) / 10;
  const H = Math.round(container.scrollHeight * 10) / 10;

  // ── largest axis-aligned empty rectangle ────────────────────────────────
  // Candidate edges = container edges + every card edge. Every (x1,x2)x(y1,y2)
  // pair is tested against every card box; the biggest one that hits nothing
  // wins.
  // ponytail: O(n^4) over the candidate edges — ~25 cards is ~50 x-edges and
  // ~50 y-edges, so ~1.5M cheap rectangle-overlap tests, a few ms. Ceiling is
  // roughly 60 cards; past that switch to the O(n^2) maximal-rectangle sweep.
  const xs = [...new Set([0, W, ...cards.flatMap((c) => [c.x, c.x + c.w])])].sort(
    (a, b) => a - b,
  );
  const ys = [...new Set([0, H, ...cards.flatMap((c) => [c.y, c.y + c.h])])].sort(
    (a, b) => a - b,
  );
  const EPS = 0.5; // ignore hairline slivers between abutting boxes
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
          for (const c of cards) {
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

  const cardArea = cards.reduce((s, c) => s + c.w * c.h, 0);
  return {
    containerWidth: W,
    pageHeight: H,
    cardCount: cards.length,
    largestEmptyRect: best,
    totalEmptyArea: Math.round(W * H - cardArea),
    rows,
    unstubbed: window.__harnessUnstubbed ?? [],
  };
};

const browser = await chromium.launch({ executablePath: CHROMIUM });
const summary = [];

for (const facet of FACETS) {
  for (const variant of VARIANTS) {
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
          window.__harnessUnstubbed = [];
        }, theme);
        const page = await ctx.newPage();
        page.on("console", (m) => {
          const t = m.text();
          if (t.includes("[harness] unstubbed")) {
            console.log("  !!", t);
            void page
              .evaluate((s) => window.__harnessUnstubbed.push(s), t)
              .catch(() => {});
          }
        });

        const url = `${BASE}/review/harness/settings-facets?facet=${facet}&variant=${variant}`;
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page
          .waitForSelector('[data-testid="settings-page"] > *', { timeout: 20000 })
          .catch(() => {});
        await page.waitForTimeout(2500);

        const themeInfo = await page.evaluate(() => ({
          dark: document.documentElement.classList.contains("dark"),
          bg: getComputedStyle(document.body).backgroundColor,
        }));
        const themeOk =
          themeInfo.dark === (theme === "dark") && bgMatches(themeInfo.bg, theme);
        if (!themeOk) {
          console.log(
            `THEME-ASSERT-FAIL ${facet}/${variant}/${theme}/${width} ` +
              `dark=${themeInfo.dark} bg=${themeInfo.bg} — CAPTURE UNUSABLE`,
          );
        }

        const m = await page.evaluate(MEASURE);
        const file = path.join(
          OUT,
          `${TAG}-${facet}-${variant}-${theme}-${width}.png`,
        );
        await page.screenshot({ path: file, fullPage: true });

        const record = {
          facet,
          variant,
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

console.log("\n=== SUMMARY (" + TAG + ") ===");
console.log(
  "facet      variant      theme width  pageH   largestEmptyRect(area @ w x h)      totalEmpty  worstRaggedRow",
);
for (const r of summary) {
  const ler = r.largestEmptyRect ?? { area: 0, w: 0, h: 0, y: 0 };
  const worst = (r.rows ?? []).reduce(
    (a, b) => (b.ragged > (a?.ragged ?? -1) ? b : a),
    null,
  );
  console.log(
    [
      r.facet.padEnd(10),
      r.variant.padEnd(12),
      r.theme.padEnd(5),
      String(r.width).padEnd(6),
      String(r.pageHeight ?? "-").padEnd(7),
      `${String(ler.area).padStart(8)} @ ${ler.w}x${ler.h} y=${ler.y}`.padEnd(36),
      String(r.totalEmptyArea ?? "-").padEnd(11),
      worst ? `${worst.ragged}px ${worst.kind}` : "-",
      (() => {
        const cg = (r.rows ?? []).find((x) => String(x.kind).startsWith("columns"));
        return cg ? `colSpread=${cg.columnBottoms?.spread ?? "-"}px` : "";
      })(),
      r.themeOk ? "" : "  <<THEME-ASSERT-FAIL",
    ].join(" "),
  );
}
