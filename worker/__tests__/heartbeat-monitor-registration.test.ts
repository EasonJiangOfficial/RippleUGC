import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

it("registers the shared monitor on the separate Inspiration service as well as Scheduler", () => {
  const source = ts.createSourceFile("worker/index.ts", readFileSync("worker/index.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const registrations: ts.IfStatement[] = [];
  function visit(node: ts.Node) {
    if (ts.isIfStatement(node) && node.thenStatement.getText(source).startsWith("cron.schedule(") && node.thenStatement.getText(source).includes("runHeartbeatMonitor(service)")) registrations.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(registrations).toHaveLength(1);
  expect(registrations[0].expression.getText(source)).toBe('roles.has("housekeeping") || roles.has("enrich")');
  expect(registrations[0].thenStatement.getText(source)).toContain("safeWithCronLock(service,");
});
