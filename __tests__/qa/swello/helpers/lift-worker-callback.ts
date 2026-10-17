/**
 * Lifts real functions out of worker/index.ts by TypeScript AST and runs them
 * with their free variables supplied explicitly, for
 * __tests__/qa/swello/drive-consent.db.test.ts.
 *
 * The free identifiers of each lifted function are COMPUTED (the checker
 * resolves every expression identifier; one declared outside the function, in
 * worker/index.ts, is free; lib/@types declarations are globals). `bind`
 * refuses at load time when a free identifier has no binding, so a worker
 * change that closes over a new name surfaces as ONE message naming it, not as
 * a ReferenceError in every test.
 */
import ts from "typescript";

const WORKER = "worker/index.ts";
const program = ts.createProgram([WORKER], { noResolve: true, noEmit: true, target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts", "lib.dom.d.ts"], types: ["node"] });
const source = program.getSourceFile(WORKER)!;
if (!source) throw Error(`${WORKER} not found from ${process.cwd()}`);
const checker = program.getTypeChecker();

export function findInWorker(match: (node: ts.Node, src: ts.SourceFile) => ts.Node | undefined, what: string): ts.Node {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node) => { found ??= match(node, source); if (!found) ts.forEachChild(node, visit); };
  visit(source);
  if (!found) throw Error(`${what} missing from ${WORKER}`);
  return found;
}

/** Names a binding is NOT needed for: property names, type positions, labels. */
function isValueReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if (ts.isQualifiedName(p) && p.right === id) return false;
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p)) && p.name === id) return false;
  if (ts.isBindingElement(p) && p.propertyName === id) return false;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  for (let n: ts.Node = id; n; n = n.parent) if (ts.isTypeNode(n) || ts.isTypeParameterDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n)) return false;
  return true;
}

export function freeIdentifiers(fn: ts.Node): string[] {
  const free = new Set<string>();
  const inside = (decl: ts.Declaration) => decl.getSourceFile() === source && decl.pos >= fn.pos && decl.end <= fn.end;
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && isValueReference(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const decls = symbol?.declarations;
      // No symbol at all = unresolved: report it (fail closed). A symbol with no
      // declarations is an intrinsic (`undefined`); lib/@types ones are globals.
      if (!symbol) free.add(node.text);
      else if (decls?.some(d => d.getSourceFile() === source) && !decls.some(inside)) free.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return [...free].sort();
}

/**
 * Transpiles `fn` and returns a factory that closes it over `bindings`.
 * `sample` is a binding object built with placeholder per-test values; its
 * keys are checked against the computed free identifiers NOW (load time).
 */
export function bind<B extends Record<string, unknown>>(fn: ts.Node, what: string, sample: B) {
  const free = freeIdentifiers(fn);
  const missing = free.filter(name => !(name in sample));
  if (missing.length) throw Error(`${what} closes over ${missing.length} name(s) the harness does not bind: ${missing.join(", ")}. Bind each to the real export or a faithful per-test value.`);
  const js = ts.transpileModule(`const lifted = (${fn.getText(source)});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return {
    free,
    with(bindings: B) {
      const keys = Object.keys(bindings);
      return new Function(...keys, `${js}; return lifted;`)(...keys.map(k => bindings[k]));
    },
  };
}
