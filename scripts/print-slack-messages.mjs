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

const LIMIT_MS = 50_000;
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
    timeout: LIMIT_MS,
    killSignal: "SIGKILL",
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
  const why =
    error?.code === "ETIMEDOUT"
      ? `scripts/slack-messages/print.ts was stopped after ${LIMIT_MS / 1000} seconds, before it could say which message it was printing.`
      : (error?.message ?? `stopped by ${signal}`);
  console.error(`The Slack messages were not printed: ${why}`);
}
process.exitCode = status ?? 1;
