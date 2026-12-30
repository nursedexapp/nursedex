import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { resolve } = createRequire(import.meta.url);
const NEEDS = [
  "tsx",
  "next/server",
  "@sentry/nextjs",
  "@supabase/supabase-js",
  "stripe",
];

const missing = NEEDS.filter((name) => {
  try {
    resolve(name);
    return false;
  } catch {
    return true;
  }
});
if (missing.length > 0) {
  console.error(
    `The Slack messages were not printed: ${missing.join(", ")} not installed. Run npm ci in this checkout, then print again.`,
  );
  process.exit(1);
}

const kept = ["PATH", "HOME", "TMPDIR", "LANG", "NODE_V8_COVERAGE"];
const { status, signal, error } = spawnSync(
  process.execPath,
  [
    "--import",
    pathToFileURL(resolve("tsx")).href,
    join(here, "slack-messages", "print.ts"),
    ...process.argv.slice(2),
  ],
  {
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...Object.fromEntries(
        kept
          .filter((name) => process.env[name] !== undefined)
          .map((name) => [name, process.env[name]]),
      ),
      TZ: "UTC",
      TSX_TSCONFIG_PATH: join(here, "slack-messages", "tsconfig.json"),
    },
  },
);
if (error || signal) {
  console.error(
    `The Slack messages were not printed: ${error?.message ?? `stopped by ${signal}`}`,
  );
}
process.exit(status ?? 1);
