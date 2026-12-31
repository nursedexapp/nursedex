// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { readExecuted } from "./executed";

let folder: string;

beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "slack-executed-")));
  mkdirSync(join(folder, "coverage"));
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

it.each(["plain.mjs", "plain.js", "plain.cjs"])(
  "tells what ran in %s, which has no source map",
  (file) => {
    writeFileSync(
      join(folder, file),
      `function tell(text) {
  return text;
}
if (process.argv.length > 50) {
  tell("not run");
}
tell("run");
`,
    );
    const { status } = spawnSync(process.execPath, [join(folder, file)], {
      env: { ...process.env, NODE_V8_COVERAGE: join(folder, "coverage") },
      timeout: 10_000,
    });
    expect(status).toBe(0);
    const executed = readExecuted(join(folder, "coverage"), folder);
    expect(executed.loaded(file)).toBe(true);
    expect(executed.ran({ file, line: 7, column: 0 })).toBe(true);
    expect(executed.ran({ file, line: 5, column: 2 })).toBe(false);
  },
);
