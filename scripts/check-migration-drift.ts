import { runDriftCheck } from "./migration-drift";
import { makeBranchLookup } from "./migration-branches";
import { readMigrationList } from "./read-migration-list";
import { announce } from "./slack-alert";
import { currentRunUrl } from "./supabase-cli-output";

async function main(): Promise<void> {
  const code = await runDriftCheck({
    readList: () => readMigrationList(),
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
