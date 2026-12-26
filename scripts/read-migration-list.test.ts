// @vitest-environment node
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { readMigrationList } from "./read-migration-list";

const node = (code: string, timeoutMs?: number) =>
  readMigrationList({
    command: process.execPath,
    args: ["-e", code],
    timeoutMs,
  });

describe("readMigrationList", () => {
  it("answers with everything the command printed and its exit code", async () => {
    await expect(
      node('process.stdout.write("one\\ntwo"); process.exitCode = 3'),
    ).resolves.toEqual({ stdout: "one\ntwo", exitCode: 3 });
  });

  it("stops a command that hangs, and says so", async () => {
    await expect(node("setInterval(() => {}, 1000)", 100)).rejects.toThrow(
      "supabase migration list gave no answer in 0.1 seconds",
    );
  });

  it("lets the check finish while a process the command started still runs", async () => {
    const reader = join(process.cwd(), "scripts/read-migration-list.ts");
    const script = `
      const { readMigrationList } = require(${JSON.stringify(reader)});
      readMigrationList({
        command: "/bin/sh",
        args: ["-c", "sleep 20 2>/dev/null & wait"],
        timeoutMs: 100,
      }).catch((err) => console.log(err.message));`;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "-e", script],
      { timeout: 10_000 },
    );
    expect(stdout).toContain("gave no answer");
  }, 15_000);

  it("fails when the command cannot be started", async () => {
    await expect(
      readMigrationList({ command: "no-such-command-here" }),
    ).rejects.toThrow(/ENOENT/);
  });
});
