/**
 * What a page downloads up front: the client code its entry files import
 * statically. These packages must stay out of it.
 *
 * Every page (the root layout, its error pages and instrumentation-client.ts):
 * - @sentry/nextjs: prod builds have no DSN, so the SDK never runs. A static
 *   import still put about 115 KB gzip in the shared chunk of every page.
 * - zod: rest-alert.ts imported one formatter from ride-pushes.ts, and with it
 *   the whole step schema tree, so /login loaded zod (about 32 KB gzip).
 * - better-auth: the DEMO pill read the session with authClient.useSession(),
 *   which put the auth client on every page and asked /api/auth/get-session on
 *   each launch and focus. The pill now reads the session on the server.
 *
 * The home and Progress (/more/metrics):
 * - zod: client code there took a constant or a helper from a file that also
 *   holds a zod schema (home/layout.ts, ai-checkin.ts, workout-player.ts,
 *   exercise-art/schema.ts). Those parts now live in files without zod.
 * - The home also must not load the exercise drawings (src/lib/exercise-art):
 *   the Recent PRs widget took two formatters from PrFeedList.tsx, which
 *   brought the renderer and every spec loader with it.
 * - The home also must not load edit mode up front: HomeEditGrid with
 *   @dnd-kit (about 16 to 20 KB gzip) and the widget sheets. HomeGrid loads
 *   them with import() when the user starts to enter edit mode.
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
const BETTER_AUTH = ["better-auth", "@better-auth/oauth-provider"];

type Rule = {
  /** Entry files, as server code; instrumentation-client.ts is client code. */
  entries: string[];
  /** Packages the client code must not import. */
  packages: string[];
  /** Local folders the client code must not import from. */
  folders?: string[];
  /** Local files the client code must not import. */
  files?: string[];
  /** Client files the code must not reach, by repo-relative path. */
  reach?: (file: string) => boolean;
};

const SHARED: Rule = {
  entries: [
    "src/app/layout.tsx",
    "src/app/error.tsx",
    "src/app/global-error.tsx",
    "src/app/not-found.tsx",
    "src/app/loading.tsx",
    "instrumentation-client.ts",
  ],
  packages: ["@sentry/nextjs", "zod", ...BETTER_AUTH],
};
const HOME: Rule = {
  entries: ["src/app/page.tsx", "src/app/loading.tsx"],
  packages: ["zod", "@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities"],
  folders: ["src/lib/exercise-art"],
  files: [
    "src/components/features/home/HomeEditGrid.tsx",
    "src/components/features/home/WidgetSheet.tsx",
    "src/components/features/home/WidgetGallerySheet.tsx",
  ],
};
const PROGRESS: Rule = {
  entries: ["src/app/more/metrics/page.tsx", "src/app/more/metrics/loading.tsx"],
  packages: ["zod"],
};
const EXERCISE: Rule = {
  entries: ["src/app/programs/[id]/workout/exercises/[programExerciseId]/page.tsx"],
  packages: ["zod"],
  reach: (file) => /^src\/components\/features\/(bike|run)\//.test(file),
};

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

/**
 * Each forbidden package, folder or client file of the rule in its static
 * client code, with the import chain that brings it in.
 */
function forbiddenInClient(rule: Rule): string[] {
  // A file can be reached as server code first and as client code later, so
  // the walk keys each visit on both.
  const parent = new Map<string, string | null>();
  const key = (file: string, client: boolean) => `${client ? "client" : "server"}:${file}`;
  const chain = (k: string) => {
    const out: string[] = [];
    for (let c: string | null | undefined = k; c; c = parent.get(c)) out.unshift(path.relative(root, c.slice(c.indexOf(":") + 1)));
    return out.join(" -> ");
  };
  const folders = (rule.folders ?? []).map((f) => path.join(root, f) + path.sep);
  const files = new Set((rule.files ?? []).map((f) => path.join(root, f)));
  const queue = rule.entries.map((e) => key(path.join(root, e), e === "instrumentation-client.ts"));
  for (const k of queue) parent.set(k, null);
  const found: string[] = [];
  while (queue.length) {
    const k = queue.shift()!;
    const file = k.slice(k.indexOf(":") + 1);
    const { directives, imports } = parse(file);
    if (directives.includes("use server")) continue;
    const client = k.startsWith("client:") || directives.includes("use client");
    if (client && rule.reach?.(path.relative(root, file))) found.push(chain(k));
    for (const spec of imports) {
      const local = resolveLocal(file, spec);
      if (local) {
        if (client && (folders.some((f) => local.startsWith(f)) || files.has(local))) {
          found.push(`${path.relative(root, local)}: ${chain(k)}`);
          continue;
        }
        const next = key(local, client);
        if (!parent.has(next)) {
          parent.set(next, k);
          queue.push(next);
        }
      } else if (client && rule.packages.includes(packageOf(spec))) {
        found.push(`${spec}: ${chain(k)}`);
      }
    }
  }
  return found;
}

describe("shared client bundle", () => {
  it("does not import @sentry/nextjs, zod or better-auth statically", () => {
    expect(forbiddenInClient(SHARED)).toEqual([]);
  });
});

describe("home client bundle", () => {
  it("does not import zod, the exercise drawings or edit mode statically", () => {
    expect(forbiddenInClient(HOME)).toEqual([]);
  });
});

describe("Progress client bundle", () => {
  it("does not import zod statically", () => {
    expect(forbiddenInClient(PROGRESS)).toEqual([]);
  });
});

/**
 * The exercise page shows a strength exercise's set list, or a bike or run
 * screen. Imported statically, the bike and run screens (about 31 files, with
 * zod through bike/useRide.ts) were in the chunks of every exercise, strength
 * too. They load through next/dynamic in endurance-screens.tsx instead, and
 * the workout page loads them with import() in idle time
 * (EnduranceScreensPreload.tsx), never statically.
 */
describe("exercise and workout page client bundle", () => {
  it.each([
    "src/app/programs/[id]/workout/exercises/[programExerciseId]/page.tsx",
    "src/app/programs/[id]/workout/page.tsx",
  ])("%s does not import a bike or run screen, or zod, statically", (page) => {
    expect(forbiddenInClient({ ...EXERCISE, entries: [page] })).toEqual([]);
  });
});
