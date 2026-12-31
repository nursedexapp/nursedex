// @vitest-environment node
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";

const TSX = pathToFileURL(createRequire(__filename).resolve("tsx")).href;

it.each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)(
  "leaves no folder behind when it is stopped by %s",
  async (signal, code) => {
    const temporary = mkdtempSync(join(tmpdir(), "print-stopped-"));
    const folders = () =>
      readdirSync(temporary).filter((name) => name.startsWith("slack-check-"));
    try {
      const print = spawn(
        process.execPath,
        ["--import", TSX, join(__dirname, "print.ts")],
        {
          stdio: "ignore",
          env: {
            NODE_ENV: "test",
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TMPDIR: temporary,
            TZ: "UTC",
            TSX_TSCONFIG_PATH: join(__dirname, "tsconfig.json"),
          },
        },
      );
      const ended = once(print, "close");
      await vi.waitFor(() => expect(folders()).not.toEqual([]), {
        timeout: 20_000,
        interval: 10,
      });
      print.kill(signal);
      expect((await ended)[0]).toBe(code);
      expect(folders()).toEqual([]);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
  30_000,
);
