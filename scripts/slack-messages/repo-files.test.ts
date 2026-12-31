// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { cronJobs } from "./repo-files";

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
