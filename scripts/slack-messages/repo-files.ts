import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const CRON_FOLDER = "src/app/api/cron";

export function cronJobs(root: string): string[] {
  const folder = join(root, CRON_FOLDER);
  return readdirSync(folder).filter((name) =>
    existsSync(join(folder, name, "route.ts")),
  );
}

const NOT_WHAT_SHIPS =
  /\.(test|spec)\.[a-z]+$|\.md$|^(docs|Documents|e2e|test|data|public)\/|\/__tests__\/|^scripts\/slack-messages\/|^\.claude\/|^package-lock\.json$/;

export function filesThatShip(root: string): Map<string, string> {
  const named = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((path) => path && !NOT_WHAT_SHIPS.test(path));
  if (named.length === 0) {
    throw new Error(
      `git listed no source files in ${root}, so nothing was read.`,
    );
  }
  return new Map(
    named.flatMap((path) => {
      const text = readIfThere(join(root, path));
      return text === null ? [] : [[path, text] as const];
    }),
  );
}

function readIfThere(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}
