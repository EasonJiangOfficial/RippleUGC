import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it.each(["lib/admin-auth.ts", "lib/va/auth.ts", "lib/plan.ts", "lib/admin/impersonation.ts"])("keeps %s outside the app-session seam", (file) => {
  const src = readFileSync(resolve(process.cwd(), file), "utf8");
  // Neither the module, a re-export of it, nor the actor itself.
  expect(src).not.toMatch(/app-session/);
  expect(src).not.toMatch(/mcp\/actor/);
  expect(src).not.toMatch(/\bcurrentMcpActor\b/);
  expect(src).not.toMatch(/\bgetAppSession\b/);
});

it("uses run-only async context and keeps the requireSession branch within eight lines", () => {
  const actor = readFileSync(resolve(process.cwd(), "lib/mcp/actor.ts"), "utf8");
  expect(actor).toContain("new AsyncLocalStorage<McpActor>()");
  expect(actor).toContain("actors.run(actor, fn)");
  expect(actor).not.toMatch(/\.enterWith\s*\(/);
  const session = readFileSync(resolve(process.cwd(), "lib/session.ts"), "utf8");
  const branch = session.split("export async function requireSession() {\n")[1].split("  const session = await getServerSession")[0];
  expect(branch.trimEnd().split("\n").length).toBeLessThanOrEqual(8);
});
