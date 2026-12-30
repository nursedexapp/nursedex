// @vitest-environment node
import { describe, expect, it } from "vitest";
import { filesNamingSlackOutsideCode, findSenders } from "./senders";

const CLIENT = `
export async function slackPost(method: string, payload: unknown) {
  return fetch(\`https://slack.com/api/\${method}\`, { body: JSON.stringify(payload) });
}`;

function sendersIn(files: Record<string, string>) {
  const { places, unfollowed } = findSenders(new Map(Object.entries(files)));
  return {
    calls: places.map((p) => `${p.file}:${p.line} ${p.calls}`),
    choices: places.flatMap((p) => p.choices.map((c) => `${c.file}:${c.line}`)),
    unfollowed,
  };
}

describe("findSenders", () => {
  it("finds a post made through the shared client", () => {
    const found = sendersIn({
      "src/lib/slack/client.ts": CLIENT,
      "src/lib/new.ts": `import { slackPost } from "@/lib/slack/client";
export async function tell() {
  await slackPost("chat.postMessage", { text: "Hello" });
}`,
    });
    expect(found.calls).toContain("src/lib/new.ts:3 slackPost");
  });

  it("follows a helper that posts to whoever words the message", () => {
    const found = sendersIn({
      "src/lib/slack/client.ts": CLIENT,
      "src/lib/tell.ts": `import { slackPost } from "./slack/client";
export const tell = async (text: string) => slackPost("chat.postMessage", { text });`,
      "src/lib/caller.ts": `import * as telling from "./tell";
import { tell as say } from "./tell";
export const a = () => telling.tell("One");
export const b = () => say("Two");`,
    });
    expect(found.calls).toEqual(
      expect.arrayContaining([
        "src/lib/caller.ts:3 tell",
        "src/lib/caller.ts:4 say",
      ]),
    );
  });

  it("follows a sender handed to another function under a new name", () => {
    const found = sendersIn({
      "src/lib/slack/client.ts": CLIENT,
      "scripts/run.ts": `import { slackPost } from "../src/lib/slack/client";
import { check } from "./check";
check({ postImpl: slackPost });`,
      "scripts/check.ts": `export async function check({ postImpl }: { postImpl: Function }) {
  await postImpl("chat.postMessage", { text: "Found one" });
}`,
    });
    expect(found.calls).toEqual(
      expect.arrayContaining([
        "scripts/check.ts:2 postImpl",
        "scripts/run.ts:3 check",
      ]),
    );
  });

  it.each([
    ["a webhook address", `fetch("https://hooks.slack.com/services/T0/B0/x");`],
    [
      "a method kept in a constant",
      `const POST = "https://slack.com/api/chat.postMessage";\nfetch(POST);`,
    ],
    ["the old upload method", `call("files.upload", { file });`],
  ])("finds a post straight to %s", (_name, text) => {
    expect(sendersIn({ "scripts/new.ts": text }).calls).toHaveLength(1);
  });

  it("names both sides of a choice between two wordings", () => {
    const found = sendersIn({
      "src/lib/slack/client.ts": CLIENT,
      "src/lib/new.ts": `import { slackPost } from "@/lib/slack/client";
export const tell = (ok: boolean) =>
  slackPost("chat.postMessage", {
    text: ok
      ? "It worked"
      : "It failed",
  });`,
    });
    expect(found.choices).toEqual(["src/lib/new.ts:5", "src/lib/new.ts:6"]);
  });

  it("says so when a sender is handed on in a way it cannot follow", () => {
    const found = sendersIn({
      "src/lib/slack/client.ts": CLIENT,
      "src/lib/new.ts": `import { slackPost } from "@/lib/slack/client";
["a"].forEach(slackPost.bind(null, "chat.postMessage"));
queue.push(slackPost);`,
    });
    expect(found.unfollowed).toEqual([
      "src/lib/new.ts:2 hands on slackPost",
      "src/lib/new.ts:3 hands on slackPost",
    ]);
  });

  it("leaves out calls that open a form, remove a message or read a link", () => {
    const found = sendersIn({
      "src/lib/slack/client.ts": CLIENT,
      "src/lib/new.ts": `import { slackPost } from "@/lib/slack/client";
slackPost("views.open", {});
slackPost("chat.delete", {});
slackPost("chat.getPermalink", {});`,
    });
    expect(found.calls).toEqual(["src/lib/slack/client.ts:3 fetch"]);
  });
});

it("names a workflow that posts to Slack without any of our code", () => {
  const files = new Map([
    [".github/workflows/a.yml", "run: curl https://hooks.slack.com/services/x"],
    [".github/workflows/b.yml", "uses: slackapi/slack-github-action@v2"],
    [".github/workflows/c.yml", "run: npm test"],
  ]);
  expect(filesNamingSlackOutsideCode(files)).toEqual([
    ".github/workflows/a.yml",
    ".github/workflows/b.yml",
  ]);
});
