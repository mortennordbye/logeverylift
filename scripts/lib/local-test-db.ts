import { execFileSync } from "node:child_process";
import path from "node:path";
import { assertTestDatabase } from "./test-database";

const repoRoot = path.resolve(__dirname, "../..");

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/**
 * The checkout this code runs from, as `{ main, worktree }`.
 *
 * `main` is the folder name of the main checkout, which is also the compose
 * project name: a worktree under `.claude/worktrees/<name>` has another folder
 * name, so without `-p` Docker would look for a compose project that is not
 * running. `worktree` is the worktree's folder name, or undefined in the main
 * checkout.
 */
function checkout(): { main: string; worktree?: string } {
  try {
    const gitDir = path.resolve(repoRoot, git("rev-parse", "--git-dir"));
    const commonDir = path.resolve(repoRoot, git("rev-parse", "--git-common-dir"));
    const main = path.basename(path.dirname(commonDir));
    return gitDir === commonDir ? { main } : { main, worktree: path.basename(repoRoot) };
  } catch {
    return { main: path.basename(repoRoot) };
  }
}

/**
 * `logeverylift_int_test` becomes `logeverylift_int_<worktree>_test` in a
 * worktree, so two checkouts never run tests against the same database. The
 * main checkout keeps the plain name.
 */
export function databaseNameForCheckout(name: string, worktree: string | undefined): string {
  if (!worktree) return name;
  const slug = worktree.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return slug ? name.replace(/_test$/, `_${slug}_test`) : name;
}

/**
 * The URL of a test database, for the test runners' configs.
 *
 * `override` wins (E2E_DATABASE_URL / TEST_DATABASE_URL). CI gets the Postgres
 * service on localhost:5432. Locally there is deliberately no localhost:5432
 * default: on a laptop that port can be a tunnel to a remote database, and the
 * prepare steps create a database on whatever server they reach. Instead ask
 * Docker which host port the compose Postgres is published on.
 */
export function testDatabaseUrl(name: string, override: string | undefined): string {
  if (override) return assertTestDatabase(override).toString();
  if (process.env.CI) return `postgresql://postgres:postgres@localhost:5432/${name}`;

  const { main, worktree } = checkout();
  let mapped = "";
  try {
    mapped = execFileSync(
      "docker",
      ["compose", "-p", process.env.COMPOSE_PROJECT_NAME ?? main, "-f", "docker-compose.yml", "port", "postgres", "5432"],
      { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    // Reported below.
  }
  const port = mapped.split(":").pop();
  if (!port) {
    throw new Error(
      "No test database: the compose Postgres is not running. Start it with `make dev`, " +
        "or set the URL of a *_test database explicitly.",
    );
  }
  return assertTestDatabase(
    `postgresql://postgres:postgres@localhost:${port}/${databaseNameForCheckout(name, worktree)}`,
  ).toString();
}
