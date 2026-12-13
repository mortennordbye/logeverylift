/**
 * What every page downloads: the client code the root layout, its error
 * pages and instrumentation-client.ts import statically. Two packages must
 * stay out of it.
 *
 * - @sentry/nextjs: prod builds have no DSN, so the SDK never runs. A static
 *   import still put about 115 KB gzip in the shared chunk of every page.
 * - zod: rest-alert.ts imported one formatter from ride-pushes.ts, and with it
 *   the whole step schema tree, so /login loaded zod (about 32 KB gzip).
 *
 * The walk follows server files to the first "use client" file, then every
 * static value import from there, and stops at "use server" files (the client
 * gets a reference, not the code). import() and type-only imports put nothing
 * in the bundle up front, so they are left out.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const FORBIDDEN = ["@sentry/nextjs", "zod"];
const ENTRIES = [
  "src/app/layout.tsx",
  "src/app/error.tsx",
  "src/app/global-error.tsx",
  "src/app/not-found.tsx",
  "src/app/loading.tsx",
  "instrumentation-client.ts",
];

function parse(file: string) {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false);
  const directives: string[] = [];
  for (const s of sf.statements) {
    if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) break;
    directives.push(s.expression.text);
  }
  const imports: string[] = [];
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s)) {
      const c = s.importClause;
      if (c?.isTypeOnly) continue;
      const named = c?.namedBindings;
      const onlyTypes =
        c && !c.name && named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly);
      if (!onlyTypes) imports.push((s.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(s) && s.moduleSpecifier && !s.isTypeOnly) {
      imports.push((s.moduleSpecifier as ts.StringLiteral).text);
    }
  }
  return { directives, imports };
}

function resolveLocal(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(root, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const p = base + ext;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return null;
}

const packageOf = (spec: string) => spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");

/** Each forbidden package in the shared client code, with the import chain that brings it in. */
function forbiddenInSharedClient(): string[] {
  // A file can be reached as server code first and as client code later, so
  // the walk keys each visit on both.
  const parent = new Map<string, string | null>();
  const key = (file: string, client: boolean) => `${client ? "client" : "server"}:${file}`;
  const chain = (k: string) => {
    const out: string[] = [];
    for (let c: string | null | undefined = k; c; c = parent.get(c)) out.unshift(path.relative(root, c.slice(c.indexOf(":") + 1)));
    return out.join(" -> ");
  };
  const queue = ENTRIES.map((e) => key(path.join(root, e), e === "instrumentation-client.ts"));
  for (const k of queue) parent.set(k, null);
  const found: string[] = [];
  while (queue.length) {
    const k = queue.shift()!;
    const file = k.slice(k.indexOf(":") + 1);
    const { directives, imports } = parse(file);
    if (directives.includes("use server")) continue;
    const client = k.startsWith("client:") || directives.includes("use client");
    for (const spec of imports) {
      const local = resolveLocal(file, spec);
      if (local) {
        const next = key(local, client);
        if (!parent.has(next)) {
          parent.set(next, k);
          queue.push(next);
        }
      } else if (client && FORBIDDEN.includes(packageOf(spec))) {
        found.push(`${spec}: ${chain(k)}`);
      }
    }
  }
  return found;
}

describe("shared client bundle", () => {
  it("does not import @sentry/nextjs or zod statically", () => {
    expect(forbiddenInSharedClient()).toEqual([]);
  });
});
