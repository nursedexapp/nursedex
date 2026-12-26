import { spawn } from "node:child_process";
import {
  MIGRATION_LIST_ARGS,
  runDriftCheck,
  type CliReply,
} from "./migration-drift";
import { makeBranchLookup } from "./migration-branches";
import { announce } from "./slack-alert";
import { currentRunUrl } from "./supabase-cli-output";

function readMigrationList(): Promise<CliReply> {
  return new Promise((resolve, reject) => {
    const cli = spawn("supabase", MIGRATION_LIST_ARGS, {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const chunks: Buffer[] = [];
    cli.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    cli.on("error", reject);
    cli.on("close", (code) =>
      resolve({
        stdout: Buffer.concat(chunks).toString("utf8"),
        exitCode: code ?? 1,
      }),
    );
  });
}

async function main(): Promise<void> {
  const code = await runDriftCheck({
    readList: readMigrationList,
    runUrl: currentRunUrl(process.env),
    announceImpl: announce,
    token: process.env.SLACK_BOT_TOKEN,
    log: (message) => console.log(message),
    lookupBranches: makeBranchLookup(),
  });

  if (code !== 0) process.exit(code);
}

main().catch((err: unknown) => {
  console.error(
    "Migration drift check failed:",
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});
