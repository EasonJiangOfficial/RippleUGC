// @vitest-environment jsdom
/**
 * ═══ THE HELIX GIVES ITS CONTEXT BACK ONLY WITH ITS CANVAS ═════════════════
 *
 * `destroy()` used to end with an unconditional
 * `getExtension("WEBGL_lose_context")?.loseContext()`. That is the exact
 * regression `UnderwaterGrid.tsx` and `HallOfFameField.tsx` both carry a note
 * about: a canvas hands out ONE context for its whole life, and one killed
 * this way stays killed — measured in headless Chromium 2026-09-04, a canvas
 * whose context was lost returned that same `isContextLost() === true` object
 * from every later `getContext("webgl2")`, with no restore, for ever.
 *
 * `BrandRibbon` keys its two canvases on `compact` ONLY, while the helix
 * effect also re-runs on `reduced`, `label` and `mounted` (and on every Fast
 * Refresh, and on StrictMode's double effect). Those re-runs get the SAME
 * canvas elements back — so the old teardown left a section that renders
 * nothing, with no error anywhere to find it by.
 *
 * jsdom has no WebGL2, so the context is a Proxy that answers every call. What
 * is under test is not the GL, it is the ONE branch: reuse keeps, discard
 * frees.
 */
import { describe, expect, it } from "vitest";

import { DESKTOP_HELIX, createHelix } from "../brand-ribbon-helix";

/** Every GL call answered, every enum a number, and `loseContext` counted. */
function fakeGl(lost: { n: number }) {
  return new Proxy(
    {},
    {
      get(_t, key) {
        if (typeof key !== "string") return undefined;
        // WebGL enums are SHOUTED; anything else is a method.
        if (/^[A-Z][A-Z0-9_]*$/.test(key)) return 0x1000;
        return (...args: unknown[]) => {
          switch (key) {
            case "getShaderParameter":
            case "getProgramParameter":
              return true;
            case "getParameter":
              return 16384; // MAX_TEXTURE_SIZE and MAX_ARRAY_TEXTURE_LAYERS
            case "getAttribLocation":
              return 0;
            case "getUniformLocation":
              return {};
            case "getExtension":
              return args[0] === "WEBGL_lose_context"
                ? { loseContext: () => { lost.n += 1; } }
                : null;
            default:
              return {};
          }
        };
      },
    },
  ) as unknown as WebGL2RenderingContext;
}

/** One canvas, one atlas layer, one helix — `side: 1` so no light pass. */
function build(attached: boolean) {
  const lost = { n: 0 };
  const canvas = document.createElement("canvas");
  canvas.getContext = (() => fakeGl(lost)) as unknown as HTMLCanvasElement["getContext"];
  if (attached) document.body.appendChild(canvas);
  const pass = document.createElement("canvas");
  pass.width = 256;
  pass.height = 64;
  const handle = createHelix(canvas, [pass], DESKTOP_HELIX, [0, 0.18, 0.65], 1);
  expect(handle).not.toBeNull();
  return { canvas, handle: handle!, lost };
}

describe("createHelix().destroy()", () => {
  it("keeps the context when the canvas is still in the document", () => {
    // The reuse path: StrictMode's second effect, a Fast Refresh, and every
    // `BrandRibbon` helix re-run that is not a `compact` flip. React has not
    // touched the DOM, so the next `getContext` is handed this same context.
    const { canvas, handle, lost } = build(true);
    handle.destroy();
    expect(canvas.isConnected).toBe(true);
    expect(lost.n).toBe(0);
    canvas.remove();
  });

  it("frees the context once the canvas has left the document", () => {
    // The keyed `compact` swap and the section unmounting. React removes the
    // old canvas in the mutation phase, BEFORE this passive cleanup runs, so
    // the element is already detached here — nothing will ask it for a context
    // again and Chrome's per-page context cap gets one back.
    const { handle, lost } = build(false);
    handle.destroy();
    expect(lost.n).toBe(1);
  });

  it("still deletes every GL object it made, on both paths", () => {
    for (const attached of [true, false]) {
      const deleted: string[] = [];
      const lost = { n: 0 };
      const canvas = document.createElement("canvas");
      const gl = fakeGl(lost);
      canvas.getContext = (() =>
        new Proxy(gl, {
          get(t, k) {
            if (typeof k === "string" && k.startsWith("delete")) {
              return (...a: unknown[]) => { deleted.push(k); return (t as never)[k]; };
            }
            return (t as never)[k as never];
          },
        })) as unknown as HTMLCanvasElement["getContext"];
      if (attached) document.body.appendChild(canvas);
      const pass = document.createElement("canvas");
      pass.width = 256;
      pass.height = 64;
      const h = createHelix(canvas, [pass], DESKTOP_HELIX, [0, 0.18, 0.65], 1);
      h!.destroy();
      expect(deleted).toEqual(
        expect.arrayContaining([
          "deleteProgram",
          "deleteTexture",
          "deleteBuffer",
          "deleteVertexArray",
        ]),
      );
      canvas.remove();
    }
  });
});

describe("the source keeps the rule readable", () => {
  it("guards the only loseContext() call on the canvas being gone", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const src = readFileSync(
      path.join(process.cwd(), "components/landing/brand-ribbon-helix.ts"),
      "utf8",
    );
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code.match(/\bloseContext\(\)/g) ?? []).toHaveLength(1);
    const at = code.indexOf("loseContext()");
    expect(code.slice(Math.max(0, at - 120), at)).toContain("if (!canvas.isConnected)");
  });
});
