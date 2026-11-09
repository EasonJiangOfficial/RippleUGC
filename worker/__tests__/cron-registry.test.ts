import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";

it("covers every actual active cron registration, including delegated and per-service jobs", () => {
  const found: string[] = [];
  for (const file of ["worker/index.ts", "worker/inspiration-ask.ts"]) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && node.expression.getText(source) === "cron.schedule") {
        const options = node.arguments[2];
        expect(options && ts.isObjectLiteralExpression(options)).toBe(true);
        if (!options || !ts.isObjectLiteralExpression(options)) throw new Error("Missing observed name");
        const property = options.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === "name");
        if (!property || !ts.isPropertyAssignment(property)) throw new Error("Missing cron name");
        const names = ts.isStringLiteral(property.initializer) ? [property.initializer.text]
          : property.initializer.getText(source) === "runtimeCapacityService" ? ["runtime-capacity-scheduler", "runtime-capacity-inspiration"]
          : property.initializer.getText(source) === "heartbeatMonitorService(roles)!" ? ["heartbeat-monitor-scheduler", "heartbeat-monitor-inspiration"] : [];
        expect(names.length).toBeGreaterThan(0);
        for (const name of names) {
          expect(found).not.toContain(name);
          found.push(name);
          const entry = CRON_REGISTRY[name as keyof typeof CRON_REGISTRY];
          expect(entry, name).toBeDefined();
          const argument = node.arguments[0];
          const expression = ts.isStringLiteral(argument) ? argument.text : "*/10 * * * *";
          expect(entry.schedule).toBe(expression);
          if (file.endsWith("inspiration-ask.ts")) expect(entry.role).toBe("enrich");
          else {
            let guard: ts.IfStatement | undefined;
            for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) {
              if (ts.isIfStatement(parent) && (parent.expression.getText(source).includes("roles.has") || parent.expression.getText(source) === "publishActive")) { guard = parent; break; }
            }
            if (guard?.expression.getText(source) === "publishActive") {
              expect(entry.role).toBe("publish");
              expect(source.getText()).toContain('const publishActive = roles.has("publish") && !PUBLISH_WORKER_DISABLED');
            } else expect(guard?.expression.getText(source)).toContain(`roles.has("${entry.role}")`);
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(found.sort()).toEqual(Object.keys(CRON_REGISTRY).sort());
  // 61 -> 62: the default-off, 15-minute Swello terminal-status observer.
  // 62 -> 63: bounded publish-role retry for credit-blocked Drive posts.
  // 63 -> 64: Swello receipt reconciliation on its own housekeeping cron (B4, 2026-10-16).
  // 64 -> 53 (SPEC CHANGE, owner 2026-10-21: "turn off boosted posting across
  // the board for everyone, swello is disconinuiign services"): the five Swello
  // crons, boosted-campaign-charges, partner-analytics-refresh and the four
  // boosted-{youtube,instagram,tiktok,facebook}-refresh crons are unregistered.
  // 53 -> 54 (owner 2026-10-22): the hourly daily-target-reminders sweep.
  // 54 -> 53 (SPEC CHANGE, owner 2026-10-23: "Don't offer any credits."):
  // credit-cycle-rollover is unregistered.
  // 54 -> 55 (owner 2026-11-04): member-video-warm on scrape, every 15 minutes.
  // 55 -> 56: weekly-goal milestone pings every five minutes.
  // +2: daily Discord coaching leaderboard and its same-day catch-up.
  expect(found).toHaveLength(58);
  expect(found).not.toContain("portfolio-lifecycle-sweep"); // Explicitly unhosted product.
  expect(found).not.toContain("credit-cycle-rollover");
  expect(Object.keys(CRON_REGISTRY)).not.toContain("credit-cycle-rollover");
});

it("delegated fire-and-forget jobs acquire their observation context before yielding", () => {
  const file = "worker/refresh-orchestrator-tick.ts";
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  for (const name of ["runInspirationRotationTick", "runAutoRefreshViewsTick"]) {
    const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    expect(declaration && ts.isFunctionDeclaration(declaration)).toBe(true);
    if (!declaration || !ts.isFunctionDeclaration(declaration)) throw new Error("Missing delegate");
    const first = declaration.body!.statements[0];
    expect(ts.isVariableStatement(first)).toBe(true);
    if (!ts.isVariableStatement(first)) throw new Error("Delegate yields before acquiring its lock");
    const expression = first.declarationList.declarations[0].initializer!;
    expect(ts.isAwaitExpression(expression)).toBe(true);
    if (!ts.isAwaitExpression(expression)) throw new Error("Missing primary lock await");
    expect(ts.isCallExpression(expression.expression) && expression.expression.expression.getText(source)).toBe("withCronLock");
  }
});
