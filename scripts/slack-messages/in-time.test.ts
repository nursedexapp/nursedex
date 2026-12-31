// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { inTime } from "./in-time";

it("names what was stopped, and what it had printed", async () => {
  const never = new Promise(() => {});
  await expect(
    inTime("Printing went-quiet", never, { limitMs: 5, said: () => "Halfway" }),
  ).rejects.toThrow(
    /^Printing went-quiet was stopped after 0\.005 seconds\. It had printed:\nHalfway$/,
  );
});

it("stops a late step before the whole print runs out of time", async () => {
  vi.resetModules();
  const uptime = vi.spyOn(process, "uptime").mockReturnValue(100);
  try {
    const { inTime: started } = await import("./in-time");
    uptime.mockReturnValue(144.98);
    await expect(
      started("Printing last", new Promise(() => {})),
    ).rejects.toThrow("Printing last was stopped after 0.02 seconds.");
  } finally {
    uptime.mockRestore();
  }
});

it("hands back what finished in time", async () => {
  await expect(inTime("Printing", Promise.resolve("done"))).resolves.toBe(
    "done",
  );
});

it("stops a command that never ends, and what that command started", async () => {
  const folder = mkdtempSync(join(tmpdir(), "in-time-"));
  const ready = join(folder, "ready");
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    const { runToEnd } = await import("./in-time");
    const stopped = runToEnd("Printing hangs", "/bin/sh", {
      args: [
        "-c",
        'sleep 600 & echo $! > "$0.new"; mv "$0.new" "$0"; wait',
        ready,
      ],
      limitMs: 600_000,
    }).catch((err: Error) => err.message);
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true), 4000);
    vi.advanceTimersByTime(600_000);
    expect(await stopped).toBe(
      "Printing hangs was stopped after 600 seconds. It had printed nothing.",
    );
    const started = Number(readFileSync(ready, "utf8"));
    expect(started).toBeGreaterThan(1);
    await vi.waitFor(() => expect(() => process.kill(started, 0)).toThrow());
  } finally {
    vi.useRealTimers();
    rmSync(folder, { recursive: true });
  }
});
