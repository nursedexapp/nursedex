import { spawn } from "node:child_process";
import { MIGRATION_LIST_ARGS, type CliReply } from "./migration-drift";

const ANSWER_WITHIN_MS = 60_000;

export function readMigrationList({
  command = "supabase",
  args = MIGRATION_LIST_ARGS,
  timeoutMs = ANSWER_WITHIN_MS,
}: {
  command?: string;
  args?: string[];
  timeoutMs?: number;
} = {}): Promise<CliReply> {
  return new Promise((resolve, reject) => {
    const cli = spawn(command, args, { stdio: ["ignore", "pipe", "inherit"] });
    const timer = setTimeout(() => {
      cli.kill("SIGKILL");
      cli.stdout.destroy();
      reject(
        new Error(
          `supabase migration list gave no answer in ${timeoutMs / 1000} seconds`,
        ),
      );
    }, timeoutMs);
    const chunks: Buffer[] = [];
    cli.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    cli.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    cli.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        stdout: Buffer.concat(chunks).toString("utf8"),
        exitCode: code ?? 1,
      });
    });
  });
}
