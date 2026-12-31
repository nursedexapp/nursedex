// @vitest-environment node
import "next/dist/server/node-environment-baseline";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { everyCronJobSaysTheSame } from "./alerts";
import { alert } from "./message";
import { CRON_FOLDER } from "./repo-files";

const PRINTED = [
  {
    ...alert("cron-threw"),
    payload: { text: "Cron failed: `publish-scheduled-posts`\nIt timed out" },
  },
];

describe("the check that every cron job words its failure alike", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "cron-jobs-"));
  });
  afterEach(() => rmSync(root, { recursive: true }));

  const addJob = (job: string, text: string) => {
    const folder = join(root, CRON_FOLDER, job);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "route.ts"),
      `export async function GET() {
        await fetch("https://slack.com/api/chat.postMessage", {
          method: "POST",
          body: ${JSON.stringify(JSON.stringify({ text }))},
        });
        return new Response("", { status: 500 });
      }`,
    );
  };
  const check = (printed = PRINTED) =>
    everyCronJobSaysTheSame(root, printed, () => "");

  it("passes jobs that differ only in their name and their reason", async () => {
    addJob("send-reminders", "Cron failed: `send-reminders`\nNo such table");
    addJob("tidy-up", "Cron failed: `tidy-up`\nIt timed out");
    await expect(check()).resolves.toBeUndefined();
  });

  it("fails, naming the job, where one opens in its own words", async () => {
    addJob("send-reminders", "Cron failed: `send-reminders`\nIt timed out");
    addJob("tidy-up", "The tidy up stopped early");
    await expect(check()).rejects.toThrow(
      "The tidy-up job words its failure in its own way",
    );
  });

  it("leaves out a job whose own message is printed already", async () => {
    addJob("tidy-up", "The tidy up stopped early");
    await expect(
      check([
        ...PRINTED,
        {
          ...alert("cron-threw-tidy-up"),
          payload: { text: "The tidy up stopped early" },
        },
      ]),
    ).resolves.toBeUndefined();
  });
});
