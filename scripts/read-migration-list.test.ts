// @vitest-environment node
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

  it("fails when the command cannot be started", async () => {
    await expect(
      readMigrationList({ command: "no-such-command-here" }),
    ).rejects.toThrow(/ENOENT/);
  });
});
