// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cronJobs, filesThatShip } from "./repo-files";

describe("the files that ship", () => {
  let root: string;
  beforeEach(() => {
    const setByAGitHook = Object.keys(process.env).filter((name) =>
      name.startsWith("GIT_"),
    );
    for (const name of setByAGitHook) vi.stubEnv(name, undefined);
    root = mkdtempSync(join(tmpdir(), "files-that-ship-"));
    execFileSync("git", ["init", "-q", root]);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true });
  });

  it("leaves out one that git still lists and the disk no longer holds", () => {
    writeFileSync(join(root, "kept.ts"), "kept");
    writeFileSync(join(root, "gone.ts"), "gone");
    execFileSync("git", ["-C", root, "add", "kept.ts", "gone.ts"]);
    rmSync(join(root, "gone.ts"));
    expect([...filesThatShip(root)]).toEqual([["kept.ts", "kept"]]);
  });

  it("fails on one that is there and cannot be read", () => {
    symlinkSync(tmpdir(), join(root, "unread.ts"));
    expect(() => filesThatShip(root)).toThrow("EISDIR");
  });

  it("fails when git lists nothing, never reading that as no messages", () => {
    writeFileSync(join(root, "notes.md"), "no source file");
    expect(() => filesThatShip(root)).toThrow(
      `git listed no source files in ${root}, so nothing was read.`,
    );
  });
});

it("lists the folders that hold a job, and nothing else beside them", () => {
  const root = mkdtempSync(join(tmpdir(), "cron-jobs-"));
  const jobs = join(root, "src/app/api/cron");
  try {
    mkdirSync(join(jobs, "nightly-copy"), { recursive: true });
    writeFileSync(join(jobs, "nightly-copy", "route.ts"), "");
    mkdirSync(join(jobs, "shared"));
    writeFileSync(join(jobs, "shared", "words.ts"), "");
    writeFileSync(join(jobs, ".DS_Store"), "");
    expect(cronJobs(root)).toEqual(["nightly-copy"]);
  } finally {
    rmSync(root, { recursive: true });
  }
});
