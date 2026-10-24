// Real-browser layout audit for the coach creator page
// (/review/harness/creator-detail-coach: the REAL community and brand creator
// pages over a stubbed fetch, inside the production column's geometry).
//
// WHY: every check below is layout, and jsdom has no layout. The 2026-10-23
// review measured each of these by hand; this makes them a check that fails.
//   1. First video tile top < 300px at 1200x900 and 1440x900, measured in the
//      PRODUCTION column (the harness's w-60 sidebar spacer must be there, or
//      the number means nothing: fail closed).
//   2. No horizontal page scroll at 390 (scrollWidth == clientWidth).
//   3. The ops tab strip fits at 390 (no hidden "Info" tab).
//   4. The identity block at 390 is <= 300px tall (it was ~360).
//   5. Calendar cells keep visible platform dots at 390.
//   6. The Progress log list shows its "more below" fade when it overflows.
//   7. The notes columns end level at >= 1024.
// View-as (S5) adds the impersonation banner on top; its tile top is printed,
// not asserted.
//
// Usage (starts nothing; a dev server for THIS worktree must be running):
//   BASE=http://localhost:3147 node e2e/visual/creator-coach-layout-audit.mjs
// In the sealed QA worktree: scripts/qa/infra/qa.sh node e2e/visual/creator-coach-layout-audit.mjs

import { chromium } from "playwright";

const BASE = process.env.BASE ?? process.env.QA_ORIGIN ?? "http://localhost:3147";
const PATH = "/review/harness/creator-detail-coach";

const failures = [];
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
  if (!ok) failures.push(msg);
};

const browser = await chromium.launch();

async function open(width, height, query = "") {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const res = await page.goto(BASE + PATH + query, { waitUntil: "networkidle" });
  if (res?.status() !== 200) throw new Error(`${PATH}${query} answered ${res?.status()}`);
  await page.getByTestId("creator-videos-card").locator("li > button").first().waitFor();
  await page.getByTestId("creator-target-calendar").locator("li[data-date]").first().waitFor();
  await page.waitForTimeout(500);
  if (errors.length) throw new Error(`page errors: ${errors.join(" | ")}`);
  return page;
}

const tileTop = (page) =>
  page.evaluate(() =>
    Math.round(document.querySelector('[data-testid="creator-videos-card"] li > button').getBoundingClientRect().top),
  );

try {
  for (const [w, h] of [[1200, 900], [1440, 900]]) {
    for (const [name, q] of [["S1", "?state=new"], ["S2", ""], ["brand twin", "?twin=brand"]]) {
      const page = await open(w, h, q);
      const rail = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="harness-sidebar-spacer"]');
        return el ? Math.round(el.getBoundingClientRect().width) : 0;
      });
      check(rail === 240, `${name} ${w}: production sidebar spacer is 240px (got ${rail})`);
      const top = await tileTop(page);
      check(top < 300, `${name} ${w}x${h}: first video tile top ${top}px < 300`);
      if (name === "S2") {
        const notes = await page.evaluate(() => {
          const row = [...document.querySelectorAll("div")].find((d) => d.className.includes("lg:grid-cols-2"));
          return row ? [...row.children].map((c) => Math.round(c.getBoundingClientRect().bottom)) : [];
        });
        check(notes.length === 2 && notes[0] === notes[1], `S2 ${w}: notes columns end level (${notes.join(" / ")})`);
        const fade = await page.evaluate(() => {
          const list = [...document.querySelectorAll(".max-h-\\[24rem\\]")][0];
          return {
            overflow: list.scrollHeight > list.clientHeight,
            flagged: list.hasAttribute("data-more-below"),
            mask: getComputedStyle(list).maskImage || getComputedStyle(list).webkitMaskImage || "",
          };
        });
        check(
          fade.overflow && fade.flagged && /gradient/.test(fade.mask),
          `S2 ${w}: overflowing Progress log fades its bottom edge (${JSON.stringify(fade)})`,
        );
      }
      await page.close();
    }
    const s5 = await open(w, h, "?view=readonly");
    console.log(`INFO S5 (View-as banner) ${w}x${h}: first video tile top ${await tileTop(s5)}px`);
    await s5.close();
  }

  for (const [name, q] of [["S1", "?state=new"], ["S2", ""], ["S5", "?view=readonly"]]) {
    const page = await open(390, 844, q);
    const m = await page.evaluate(() => {
      const tabs = document.querySelector('[role="tablist"]');
      const id = document.querySelector('[data-testid="creator-identity"]');
      const dots = [...document.querySelectorAll('[data-testid="day-platforms"] [role="img"]')].map(
        (e) => e.getBoundingClientRect().width,
      );
      return {
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        tabs: [tabs.scrollWidth, tabs.clientWidth],
        identity: Math.round(id.getBoundingClientRect().height),
        dots,
      };
    });
    check(m.sw === m.cw, `${name} 390: no horizontal page scroll (${m.sw} / ${m.cw})`);
    check(m.tabs[0] <= m.tabs[1], `${name} 390: ops tabs fit (${m.tabs[0]} / ${m.tabs[1]})`);
    check(m.identity <= 300, `${name} 390: identity block ${m.identity}px <= 300`);
    if (name === "S2") {
      check(
        m.dots.length > 0 && m.dots.every((x) => x > 0),
        `S2 390: calendar cells show platform dots (${m.dots.length} visible)`,
      );
    }
    console.log(`INFO ${name} 390: first video tile top ${await tileTop(page)}px`);
    await page.close();
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
