import { readdirSync, readFileSync } from "node:fs";
import { resolve, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const root = resolve("lib/mcp");
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === "__tests__") return [];
    const path = resolve(dir, entry.name);
    return entry.isDirectory() ? files(path) : /\.[cm]?[jt]sx?$/.test(path) ? [path] : [];
  });
}
const allowed: Record<string, string[]> = {
  "posts/route": ["GET", "POST"], "posts/[id]/route": ["GET", "PATCH"],
  "posts/[id]/view-history/route": ["GET"], "posts/[id]/self-approve/route": ["POST"],
  "posts/batch-plan/route": ["POST"], "accounts/route": ["GET"], "campaigns/route": ["GET"],
  "campaigns/[id]/route": ["GET"], "campaigns/[id]/stats/route": ["GET"],
  "dashboard/route": ["GET"], "dashboard/latest-posts/route": ["GET"],
  "dashboard/analytics-bands/route": ["GET"], "dashboard/top-videos/route": ["GET"],
  "finances/route": ["GET"], "community/creators/route": ["GET"],
  "community/creators/[id]/route": ["GET"], "community/creators/[id]/latest-posts/route": ["GET"],
  "community/creators/[id]/top-videos/route": ["GET"],
  "org/members/[creatorId]/posts/[postId]/route": ["GET"],
  "org/members/[creatorId]/daily-targets/route": ["GET"], "community/dashboard/route": ["GET"],
};

function scan(source: string, filename: string): string[] {
  const errors: string[] = [];
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === "getServerSession") errors.push("browser session");
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      if (specifier && ts.isStringLiteral(specifier)) {
        const path = specifier.text;
        if (/(^@\/worker(?:\/|$)|(?:^|\/)worker\/)/.test(path)) errors.push("worker import");
        if (path.includes("app/api/")) {
          const route = path.split("app/api/")[1].replace(/\.tsx?$/, "");
          if (!filename.startsWith("tools/") || !/^tools\/[^/]+\.ts$/.test(filename)) errors.push("route outside tools");
          const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
          if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) errors.push("route requires named import");
          else for (const binding of clause.namedBindings.elements) {
            const method = (binding.propertyName ?? binding.name).text;
            if (!allowed[route]?.includes(method) || method === "DELETE") errors.push(`forbidden route method ${route}:${method}`);
          }
        }
      }
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === "require")) {
      const path = node.arguments[0];
      // Nonliteral module paths could bypass the allowlist.
      if (!path || !ts.isStringLiteral(path) || /(?:app\/api|worker)/.test(path.text)) errors.push("dynamic module access");
    }
    if (ts.isCallExpression(node)) {
      const expression = node.expression.getText(ast).replace(/\s/g, "");
      if (/\bprisma\.(scheduledPost|postTarget|campaign|connectedAccount|video)\.(create|update|upsert|delete)/.test(expression)) errors.push("direct domain write");
      if (/\bprisma\.\$executeRaw/.test(expression)) errors.push("raw write");
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return errors;
}

it("enforces SR-29/SR-30 across every current and future MCP source file", () => {
  const violations = files(root).flatMap(file => scan(readFileSync(file, "utf8"), relative(root, file)).map(error => `${relative(root, file)}: ${error}`));
  expect(violations).toEqual([]);
});
it("rejects forbidden methods even when aliased on an allowed route", () => {
  expect(scan('import { DELETE as destroy } from "@/app/api/posts/[id]/route";', "tools/write.ts")).not.toEqual([]);
  expect(scan('import * as posts from "@/app/api/posts/route";', "tools/write.ts")).not.toEqual([]);
  expect(scan('import { GET } from "@/app/api/videos/route";', "tools/read.ts")).not.toEqual([]);
  expect(scan('import { GET } from "@/app/api/posts/route";', "server.ts")).not.toEqual([]);
  expect(scan('import { GET as posts } from "@/app/api/posts/route";', "tools/read.ts")).toEqual([]);
  expect(scan('prisma.scheduledPost.updateMany({});', "tools/write.ts")).not.toEqual([]);
  expect(scan('prisma.postLog.create({});', "tools/write.ts")).toEqual([]);
});
it("redacts every console.error added by U3", () => {
  for (const file of ["lib/mcp/auth.ts", "lib/mcp/call-route.ts", "lib/mcp/result.ts", "lib/mcp/define-tool.ts", "lib/mcp/server.ts", "lib/mcp/tools/me.ts", "app/api/mcp/route.ts"]) {
    const source = readFileSync(file, "utf8");
    const errors = source.match(/console\.error\([^;]+/g) ?? [];
    expect(errors.every(line => line.startsWith("console.error(redactMcpSecrets(")), file).toBe(true);
  }
});
