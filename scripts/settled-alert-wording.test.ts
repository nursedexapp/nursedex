// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runDriftCheck } from "./migration-drift";
import { announce } from "./slack-alert";
import { runUsageCheck } from "./supabase-usage";

const settled = JSON.parse(
  readFileSync(
    join(process.cwd(), "docs/design/unreadable-check-alerts.json"),
    "utf8",
  ),
) as {
  runUrl: string;
  cliReply: string;
  longCliReply: string;
  messages: { drift: string; driftLongest: string; usage: string };
};

function slack() {
  const texts: string[] = [];
  return {
    texts,
    options: {
      announceImpl: (args: { title: string; report: string }) =>
        announce({
          ...args,
          token: "xoxb-test",
          log: () => {},
          fetchImpl: (async (_url: string, init: RequestInit) => {
            texts.push(JSON.parse(String(init.body)).text);
            return new Response(JSON.stringify({ ok: true }));
          }) as typeof fetch,
        }),
      token: "xoxb-test",
      runUrl: settled.runUrl,
      log: () => {},
    },
  };
}

it.each([
  ["drift", settled.cliReply, settled.messages.drift],
  ["drift, longest", settled.longCliReply, settled.messages.driftLongest],
])("sends the settled wording: %s", async (_name, stdout, message) => {
  const { texts, options } = slack();
  await runDriftCheck({
    ...options,
    readList: async () => ({ stdout, exitCode: 1 }),
    sleep: async () => {},
    lookupBranches: () => null,
  });
  expect(texts).toEqual([message]);
});

it("sends the settled wording: usage", async () => {
  const { texts, options } = slack();
  await runUsageCheck({ ...options, raw: settled.cliReply });
  expect(texts).toEqual([settled.messages.usage]);
});
