// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const TSX = pathToFileURL(createRequire(__filename).resolve("tsx")).href;
const CHECKS = join(__dirname, "checks.ts");

it("leaves no folder behind when the print stops partway", () => {
  const temporary = mkdtempSync(join(tmpdir(), "checks-stopped-"));
  try {
    const run = spawnSync(
      process.execPath,
      [
        "--import",
        TSX,
        "-e",
        `const { readdirSync } = require("node:fs");
const { checkMessages } = require(${JSON.stringify(CHECKS)});
checkMessages(process.cwd()).catch(() => {});
console.log(readdirSync(process.env.TMPDIR).filter((name) => name.startsWith("slack-check-")).length);
process.exit(3);`,
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: { ...process.env, TMPDIR: temporary },
      },
    );
    expect(run.status, run.stderr).toBe(3);
    expect(Number(run.stdout)).toBeGreaterThan(0);
    const left = readdirSync(temporary);
    expect(left.filter((name) => name.startsWith("slack-check-"))).toEqual([]);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
