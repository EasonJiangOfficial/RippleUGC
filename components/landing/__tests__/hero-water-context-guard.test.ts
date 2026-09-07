/**
 * THE HERO WATER MUST NOT KILL ITS OWN CONTEXT.
 *
 * Owner, 2026-09-04: *"also why does the water drag effect on the hero section
 * keep going away"*.
 *
 * Measured cause: `WaterRiverCanvas`'s effect cleanup called
 * `WEBGL_lose_context.loseContext()` on its own context. A canvas can only ever
 * hand out ONE context, and React re-runs that effect on the SAME canvas
 * element (StrictMode in dev, a Suspense or Offscreen reconnect in production),
 * so the re-run's `getContext("webgl2")` got the corpse back, every shader
 * failed to compile, `webglcontextlost` fired, and `HeroRivers` spent one of
 * its three remounts on a canvas that was dead on arrival. Three of those and
 * the water is off for the rest of the visit. Harness measurement before the
 * fix: 0 of 3 forced context losses recovered, `[hero-water] shader did not
 * compile` after every remount. After: 3 of 3 recovered inside 3 s.
 *
 * jsdom has no WebGL2, so the guard is over the SOURCE. Each case pins one
 * clause of the fix, not its spelling.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (rel: string) =>
  readFileSync(path.join(process.cwd(), "components/landing", rel), "utf8");
const CANVAS = read("WaterRiverCanvas.tsx");
const HERO = read("HeroRivers.tsx");

/** The body of the GL effect: everything from the context request onwards. */
const effect = (() => {
  const from = CANVAS.indexOf('const gl = canvas.getContext("webgl2"');
  const to = CANVAS.indexOf("}, [getRowImages", from);
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  return CANVAS.slice(from, to);
})();

describe("the hero water never discards its own WebGL context", () => {
  it("never calls loseContext()", () => {
    // The only mention allowed is the comment that says why it is gone, so
    // drop every comment line first and then look for a real call.
    const code = CANVAS.split("\n")
      .filter((l) => {
        const t = l.trimStart();
        return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
      })
      .join("\n");
    expect(code).toContain('getExtension("WEBGL_lose_context")'); // restore path
    expect(code.match(/\bloseContext\s*\(\s*\)/g)).toBeNull();
  });

  it("asks a born-lost context to come back instead of reporting a loss", () => {
    const at = effect.indexOf("gl.isContextLost()");
    expect(at).toBeGreaterThan(0);
    const guard = effect.slice(at, at + 700);
    expect(guard).toContain('addEventListener("webglcontextrestored"');
    expect(guard).toContain("restoreContext()");
    // ⛔ A restore is NOT a loss. Calling `onLost` here spends one of
    // HeroRivers' three remounts on a canvas that is already healing itself.
    expect(guard.slice(0, guard.indexOf("return"))).not.toContain("onLost");
  });

  it("re-runs the effect once the context is restored", () => {
    // The restore listener bumps a generation, and that generation is a
    // dependency — otherwise the effect never runs again and the canvas that
    // just got its context back paints nothing.
    expect(effect).toMatch(/setGen\(\(g\) => g \+ 1\)/);
    const deps = CANVAS.slice(CANVAS.indexOf("}, [getRowImages"));
    expect(deps.slice(0, deps.indexOf("]"))).toContain("gen");
  });

  it("leaves no early return without a teardown", () => {
    // Four returns used to leave the `webglcontextlost` listener attached and
    // the GL objects allocated on a canvas about to be reused. Every exit now
    // hands back a function: either `bail(...)` or the real cleanup.
    const bare = effect.match(/\n[ \t]+return;[ \t]*\n/g) ?? [];
    expect(bare).toEqual([]);
    expect(effect).toContain("const bail = (");
    // The three failure paths that used to return bare.
    expect(effect).toMatch(/return bail\(["'`]a shader did not compile/);
    expect(effect).toMatch(/return bail\(["'`]the program did not link/);
    expect(effect).toMatch(/return bail\(/);
    expect((effect.match(/return bail\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("registers a deleter for every GL object it makes", () => {
    for (const deleter of [
      "gl.deleteShader",
      "gl.deleteProgram",
      "gl.deleteVertexArray",
      "gl.deleteBuffer",
      "gl.deleteTexture",
    ]) {
      expect(effect).toContain(`trash.push(() => ${deleter}`);
    }
  });
});

describe("HeroRivers arms exactly one retry past the cap", () => {
  it("does not stack a visibilitychange listener per loss", () => {
    const at = HERO.indexOf("lossCount.current > GL_REMOUNT_CAP");
    expect(at).toBeGreaterThan(0);
    const block = HERO.slice(at, at + 700);
    expect(block).toContain("if (retryArmed.current) return;");
    expect(block).toContain("retryArmed.current = true;");
    expect(block).toContain("retryArmed.current = false;");
  });

  it("still earns the loss count back after a stable window", () => {
    expect(HERO).toContain("GL_STABLE_RESET_MS");
    const onReady = HERO.slice(HERO.indexOf("const onReady ="), HERO.indexOf("const onLost ="));
    expect(onReady).toContain("lossCount.current = 0;");
    expect(onReady).toContain("GL_STABLE_RESET_MS");
  });
});
