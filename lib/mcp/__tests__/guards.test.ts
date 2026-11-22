import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const root = resolve("lib/mcp");
const sourceFiles = () => [...files(root), ...files(resolve("app/api/mcp"))];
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
  // import_video / get_video_import: enqueue and read a background import.
  // The download runs in the worker; app/api/videos/route.ts stays off (C36).
  "videos/import/route": ["POST"], "videos/import/[id]/route": ["GET"],
  // get_tiktok_posting_options and the TikTok checks in the post writes (spec Q1 (b)).
  "accounts/[id]/tiktok-creator-info/route": ["GET"],
  // create_upload: the app's own presign (caps, plan gate, signed size). Never the storage path.
  "videos/presign/route": ["POST"],
};

function scan(source: string, filename: string): string[] {
  const errors: string[] = [];
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    if (ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === "DELETE") errors.push("DELETE import");
    if (ts.isIdentifier(node) && node.text === "getServerSession") errors.push("browser session");
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      if (specifier && ts.isStringLiteral(specifier)) {
        const path = specifier.text;
        if (/(?:^|\/)worker(?:\/|$)/.test(path)) errors.push("worker import");
        if (/(?:^|\/)lib\/net(?:\/|$)/.test(path)) errors.push("network import");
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
    const member = memberAccess(node);
    if (member && /^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/.test(member.name)) {
      const model = memberAccess(member.receiver);
      if (model && /^(scheduledPost|postTarget|campaign|connectedAccount|video)$/.test(model.name)) errors.push("direct domain write");
    }
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && /^\$(executeRaw|executeRawUnsafe|queryRaw|queryRawUnsafe)$/.test(node.text)) errors.push("raw query");
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return errors;
}

it("enforces SR-29/SR-30 across every current and future MCP source file", () => {
  const violations = sourceFiles().flatMap(file => scan(readFileSync(file, "utf8"), relative(root, file)).map(error => `${relative(root, file)}: ${error}`));
  expect(violations).toEqual([]);
});
it("rejects forbidden methods even when aliased on an allowed route", () => {
  expect(scan('import { DELETE as destroy } from "@/app/api/posts/[id]/route";', "tools/write.ts")).not.toEqual([]);
  expect(scan('import * as posts from "@/app/api/posts/route";', "tools/write.ts")).not.toEqual([]);
  expect(scan('import { GET } from "@/app/api/videos/route";', "tools/read.ts")).not.toEqual([]);
  expect(scan('import { GET } from "@/app/api/videos/import/route";', "tools/read.ts")).not.toEqual([]);
  expect(scan('import { POST } from "@/app/api/videos/from-drive/route";', "tools/write.ts")).not.toEqual([]);
  expect(scan('import { GET } from "@/app/api/posts/route";', "server.ts")).not.toEqual([]);
  expect(scan('import { GET as posts } from "@/app/api/posts/route";', "tools/read.ts")).toEqual([]);
  expect(scan('prisma.scheduledPost.updateMany({});', "tools/write.ts")).not.toEqual([]);
  expect(scan('prisma.postLog.create({});', "tools/write.ts")).toEqual([]);
});
function memberAccess(node: ts.Node): { receiver: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { receiver: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return { receiver: node.expression, name: node.argumentExpression.text };
}

function scanDirectReadFields(source: string): string[] {
  const errors: string[] = [];
  const ast = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const forbidden = new Set(["storagePath", "manualEarningsOverride", "budgetCap"]);
  function visit(node: ts.Node, inSelect = false) {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && forbidden.has(node.text)) errors.push(`forbidden field ${node.text}`);
    let key: string | undefined;
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const name = ts.isComputedPropertyName(node.name) ? node.name.expression : node.name;
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) key = name.text;
    }
    if (inSelect && key?.endsWith("Snapshot")) errors.push(`forbidden select field ${key}`);
    ts.forEachChild(node, child => visit(child, inSelect || key === "select"));
  }
  visit(ast);
  return errors;
}

it("excludes private columns and snapshot selections from every MCP source file", () => {
  const violations = files(root).flatMap(file => scanDirectReadFields(readFileSync(file, "utf8")).map(error => `${relative(root, file)}: ${error}`));
  expect(violations).toEqual([]);
});
it.each(["storagePath", "manualEarningsOverride", "budgetCap"])("detects forbidden direct-read field %s", field => {
  for (const source of [
    `prisma.video.findMany({ select: { ${field}: true } });`,
    `const value = record.${field};`, `const value = record["${field}"];`,
    `const { ${field}: value } = record;`,
  ]) expect(scanDirectReadFields(source), source).toContain(`forbidden field ${field}`);
});
it.each([
  'prisma.scheduledPost.findMany({ select: { paymentPerVideoSnapshot: true } });',
  'prisma.scheduledPost.findFirst({ select: { "anythingSnapshot": true } });',
  'prisma.video.findMany({ ["select"]: { ["newSnapshot"]: true } });',
  'prisma.user.findUnique({ select: { posts: { select: { newSnapshot: true } } } });',
  'prisma.user.findUnique({ select: { posts: { select: { newSnapshot } } } });',
])("detects snapshot keys in Prisma selects: %s", source => {
  expect(scanDirectReadFields(source)).toEqual([expect.stringMatching(/^forbidden select field .*Snapshot$/)]);
});
it("allows safe direct reads and snapshot names outside selects", () => {
  expect(scanDirectReadFields('prisma.video.findMany({ select: { id: true, filename: true, clipsDeletedAt: true } });')).toEqual([]);
  expect(scanDirectReadFields('const result = { viewSnapshot: true };')).toEqual([]);
});

function scanRedaction(source: string): string[] {
  const errors: string[] = [];
  const ast = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    const member = memberAccess(node);
    if (member && ts.isIdentifier(member.receiver) && member.receiver.text === "console" && /^(error|warn)$/.test(member.name)) {
      const call = node.parent;
      if (!ts.isCallExpression(call) || call.expression !== node || call.arguments.length === 0 || !call.arguments.every(arg =>
        ts.isCallExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text === "redactMcpSecrets"
      )) errors.push("unredacted console access");
    }
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.initializer) && node.initializer.text === "console" && ts.isObjectBindingPattern(node.name)) {
      if (node.name.elements.some(binding => /^(error|warn)$/.test((binding.propertyName ?? binding.name).getText(ast).replace(/["']/g, "")))) errors.push("console alias");
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return errors;
}

function scanOuterRequest(source: string): string[] {
  const errors: string[] = [];
  const ast = ts.createSourceFile("route.ts", source, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "next/headers") errors.push("outer request import");
    if (ts.isCallExpression(node)) {
      const name = ts.isIdentifier(node.expression) ? node.expression.text : memberAccess(node.expression)?.name;
      if (name === "headers" || name === "cookies") errors.push("outer request call");
      if ((node.expression.kind === ts.SyntaxKind.ImportKeyword || name === "require") && node.arguments.some(arg => ts.isStringLiteral(arg) && arg.text === "next/headers")) errors.push("outer request import");
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return errors;
}

it("redacts errors and warnings across all current and future MCP source files", () => {
  const violations = sourceFiles().flatMap(file => scanRedaction(readFileSync(file, "utf8")).map(error => `${relative(root, file)}: ${error}`));
  expect(violations).toEqual([]);
});
/** A route file plus the local modules it imports (./handler), so logic split out of route.ts is scanned too. */
function routeSources(file: string, seen = new Set<string>()): string[] {
  if (seen.has(file)) return [];
  seen.add(file);
  const local = [...readFileSync(file, "utf8").matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)]
    .map(match => resolve(dirname(file), match[1]))
    .map(base => [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find(existsSync))
    .filter((found): found is string => !!found);
  return [file, ...local.flatMap(found => routeSources(found, seen))];
}
it("keeps every allowlisted handler isolated from the outer request, including its local modules", () => {
  expect(routeSources(resolve("app/api/videos/presign/route.ts"))).toContain(resolve("app/api/videos/presign/handler.ts"));
  const violations = Object.keys(allowed).flatMap(route => routeSources(resolve("app/api", `${route}.ts`))
    .flatMap(file => scanOuterRequest(readFileSync(file, "utf8")).map(error => `${relative(resolve("app/api"), file)}: ${error}`)));
  expect(violations).toEqual([]);
});
// lib/videos/upload-state.ts reads storagePath outside lib/mcp, so the walk
// above cannot see it. The MCP may use it only while it answers a bare boolean.
it("keeps the upload pre-check outside lib/mcp boolean-only", () => {
  const ast = ts.createSourceFile("upload-state.ts", readFileSync(resolve("lib/videos/upload-state.ts"), "utf8"), ts.ScriptTarget.Latest, true);
  const exported = ast.statements.filter(node => ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword));
  expect(exported.map(node => ts.isFunctionDeclaration(node) ? `${node.name?.text}: ${node.type?.getText(ast)}` : ts.SyntaxKind[node.kind])).toEqual(["uploadNotFinished: Promise<boolean>"]);
});
it("detects domain writes through every receiver and bracket access", () => {
  for (const receiver of ["prisma", "tx", "db"]) {
    for (const model of ["scheduledPost", "postTarget", "campaign", "connectedAccount", "video"]) {
      for (const method of ["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"]) {
        for (const source of [`${receiver}.${model}.${method}({});`, `${receiver}.${model}["${method}"]({});`, `${receiver}["${model}"]["${method}"]({});`]) {
          expect(scan(source, "tools/write.ts"), source).toContain("direct domain write");
        }
      }
    }
  }
});
it("detects all raw query forms including tagged templates and aliases", () => {
  for (const method of ["$executeRaw", "$executeRawUnsafe", "$queryRaw", "$queryRawUnsafe"]) {
    for (const source of [`db.${method}(sql);`, `tx["${method}"](sql);`, `db.${method}\`SELECT 1\`;`, `${method}(sql);`, `const query = db.${method};`]) {
      expect(scan(source, "tools/write.ts"), source).toContain("raw query");
    }
  }
});
it.each([
  "db.postLog.create({});", "tx.video.findFirst({});", "db.video.findMany({});",
  "tx.scheduledPost.findMany({select:{videoId:true}});", "prisma.mcpToken.deleteMany({});", "prisma.mcpGrant.updateMany({});",
])("allows permitted writes and reads: %s", source => {
  expect(scan(source, "tools/write.ts")).toEqual([]);
});
it.each([
  'import { DELETE as remove } from "./helper";',
  'import { DELETE } from "some-package";',
  'import worker from "@/worker";', 'import worker from "../worker";',
  'import worker from "worker";', 'export { job } from "@/worker/jobs";', 'import { safeFetch } from "@/lib/net/safe-fetch";',
])("detects forbidden imports: %s", source => {
  expect(scan(source, "tools/write.ts")).not.toEqual([]);
});
it("applies session and handler rules to transport route files", () => {
  expect(scan('getServerSession();', "../../app/api/mcp/route.ts")).toContain("browser session");
  expect(scan('import { GET } from "@/app/api/posts/route";', "../../app/api/mcp/route.ts")).toContain("route outside tools");
  expect(scan('import worker from "@/worker-tools";', "tools/read.ts")).toEqual([]);
});
it.each([
  'console.error(error);', 'console.warn(error);', 'const log = console.error;',
  'const log = console["warn"];', 'const { error: log } = console;',
  'console.error(redactMcpSecrets(error), secret);',
])("detects unsafe logging: %s", source => {
  expect(scanRedaction(source)).not.toEqual([]);
});
it.each(['console.error(redactMcpSecrets({evt:"error"}));', 'console.warn(redactMcpSecrets({evt:"warning"}));'])("allows redacted logging: %s", source => {
  expect(scanRedaction(source)).toEqual([]);
});
it.each([
  'import { headers as outer } from "next/headers";', 'import * as request from "next/headers";',
  'await headers();', 'await cookies();', 'request.headers();', 'require("next/headers");',
])("detects outer request access: %s", source => {
  expect(scanOuterRequest(source)).not.toEqual([]);
});
it("allows synthetic request headers", () => {
  expect(scanOuterRequest('req.headers.get("content-type");')).toEqual([]);
});

it("the transport's WRITE_TOOL_NAMES equals the registered write tools (SR-24 challenge before the SDK)", async () => {
  const { WRITE_TOOL_NAMES } = await import("../auth");
  const { writeTools } = await import("../tools/write");
  expect(writeTools.map(t => t.name).sort()).toEqual([...WRITE_TOOL_NAMES].sort());
  expect(writeTools.every(t => t.scope === "ripple:write")).toBe(true);
});
