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

  const TELL = `import { slackPost } from "./client";
export const tell = (text: string) => slackPost("chat.postMessage", { text });`;
  const HOOK = `export const HOOK = "https://hooks.slack.com/services/x";`;

  const MAKE = `import { tell } from "./tell";
export function make(text) {
  return async () => {
    await tell(text);
  };
}`;

  it("does not take making a function that posts for posting", () => {
    const found = sendersIn({
      "client.ts": CLIENT,
      "tell.ts": TELL,
      "make.ts": MAKE,
      "route.ts": `import { make } from "./make";\nexport const GET = make("x");`,
    });
    expect(found.calls).toEqual([
      "client.ts:3 fetch",
      "tell.ts:2 slackPost",
      "make.ts:4 tell",
    ]);
    expect(found.unfollowed).toEqual([]);
  });

  it.each<[string, Record<string, string>, string]>([
    [
      "a renamed destructuring",
      {
        "a.ts": `import { tell } from "./tell";\nrun({ post: tell });`,
        "b.ts": `export function run(deps) {\n  const { post: say } = deps;\n  say("x");\n}`,
      },
      "b.ts:3 say",
    ],
    [
      "a renamed parameter",
      {
        "a.ts": `import { tell } from "./tell";\nrun({ post: tell });`,
        "b.ts": `export const run = ({ post: say }) =>\n  say("x");`,
      },
      "b.ts:2 say",
    ],
    [
      "a member of a whole import handed on under a name",
      {
        "a.ts": `import * as telling from "./tell";\nrun({ post: telling.tell });`,
        "b.ts": `export const run = ({ post }) =>\n  post("x");`,
      },
      "b.ts:2 post",
    ],
    [
      "a sender from a file of a rarer kind",
      {
        "b.cts": `export const say = () =>\n  fetch("https://slack.com/api/x");`,
        "a.ts": `import { say } from "./b";\nsay();`,
      },
      "a.ts:2 say",
    ],
    [
      "a sender imported under the ending it is built to",
      { "a.ts": `import { tell } from "./tell.js";\ntell("x");` },
      "a.ts:2 tell",
    ],
    [
      "an environment name",
      { "a.ts": `fetch(process.env.SLACK_WEBHOOK_URL);` },
      "a.ts:1 fetch",
    ],
    [
      "an environment name kept in a constant and checked first",
      {
        "a.ts": `const url = process.env.SLACK_WEBHOOK_URL;\nif (!url) throw new Error("none");\nfetch(url);`,
      },
      "a.ts:3 fetch",
    ],
    [
      "an environment name taken apart under a new name",
      {
        "a.ts": `const { SLACK_WEBHOOK_URL: url } = process.env;\nfetch(url);`,
      },
      "a.ts:2 fetch",
    ],
    [
      "the address Slack gives for a reply",
      { "a.ts": `fetch(payload.response_url);` },
      "a.ts:1 fetch",
    ],
    [
      "an address from another file",
      {
        "hook.ts": HOOK,
        "a.ts": `import { HOOK } from "./hook";\nfetch(HOOK);`,
      },
      "a.ts:2 fetch",
    ],
    [
      "an address from another file imported whole",
      {
        "hook.ts": HOOK,
        "a.ts": `import * as slack from "./hook";\nfetch(slack.HOOK);`,
      },
      "a.ts:2 fetch",
    ],
    [
      "a post inside a callback with no name",
      {
        "a.ts": `import { tell } from "./tell";\nexport function tellAll(all) {\n  const sent = all.map((one) => tell(one));\n  return sent.length;\n}`,
        "b.ts": `import { tellAll } from "./a";\ntellAll(["x"]);`,
      },
      "b.ts:2 tellAll",
    ],
    [
      "a helper wrapped in another call",
      {
        "a.ts": `import { tell } from "./tell";\nexport const again = retry(async () => tell("x"));`,
        "b.ts": `import { again } from "./a";\nagain();`,
      },
      "b.ts:2 again",
    ],
    [
      "a class that posts as it is made",
      {
        "a.ts": `import { tell } from "./tell";\nexport class Teller {\n  constructor() {\n    tell("x");\n  }\n}`,
        "b.ts": `import { Teller } from "./a";\nnew Teller();`,
      },
      "b.ts:2 Teller",
    ],
    [
      "an import made while running",
      { "a.ts": `const { tell } = await import("./tell");\ntell("x");` },
      "a.ts:2 tell",
    ],
    [
      "a whole import made while running",
      { "a.ts": `const telling = await import("./tell");\ntelling.tell("x");` },
      "a.ts:2 tell",
    ],
    [
      "a name passed along by another file",
      {
        "index.ts": `export { tell as say } from "./tell";`,
        "a.ts": `import { say } from "./index";\nsay("x");`,
      },
      "a.ts:2 say",
    ],
    [
      "a name changed as it is exported",
      {
        "b.ts": `import { tell } from "./tell";\nexport { tell as say };`,
        "a.ts": `import { say } from "./b";\nsay("x");`,
      },
      "a.ts:2 say",
    ],
    [
      "a named default export",
      {
        "b.ts": `import { tell } from "./tell";\nexport default function shout() {\n  return tell("X");\n}`,
        "a.ts": `import loud from "./b";\nloud();`,
      },
      "a.ts:2 loud",
    ],
    [
      "a default export of something already there",
      {
        "b.ts": `import { tell } from "./tell";\nexport default tell;`,
        "a.ts": `import loud from "./b";\nloud("x");`,
      },
      "a.ts:2 loud",
    ],
    [
      "a function another one made",
      {
        "make.ts": MAKE,
        "a.ts": `import { make } from "./make";\nconst say = make("x");\nsay();`,
      },
      "a.ts:3 say",
    ],
    [
      "a function made and called at once",
      {
        "make.ts": MAKE,
        "a.ts": `import { make } from "./make";\nmake("x")();`,
      },
      `a.ts:2 make("x")`,
    ],
    [
      "a call through Slack's own package",
      { "a.ts": `client.chat.postMessage({ channel, text: "x" });` },
      "a.ts:1 postMessage",
    ],
  ])("finds a post through %s", (_shape, files, call) => {
    const found = sendersIn({ "client.ts": CLIENT, "tell.ts": TELL, ...files });
    expect(found.calls).toContain(call);
    expect(found.unfollowed).toEqual([]);
  });

  it.each<[string, Record<string, string>, string]>([
    [
      "a sender read from an object and handed to a call",
      {
        "a.ts": `import { tell } from "./tell";\nrun({ post: tell });`,
        "b.ts": `export const run = (deps) => {\n  queue.push(deps.post);\n};`,
      },
      "b.ts:2 hands on post",
    ],
    [
      "a member of a whole import handed to a call",
      {
        "a.ts": `import * as telling from "./tell";\nqueue.push(telling.tell);`,
      },
      "a.ts:2 hands on tell",
    ],
    [
      "a whole import handed to a call",
      { "a.ts": `import * as telling from "./tell";\nregister(telling);` },
      "a.ts:2 hands on telling",
    ],
    [
      "a member picked by its text",
      { "a.ts": `import * as telling from "./tell";\ntelling["tell"]("x");` },
      "a.ts:2 hands on telling",
    ],
    [
      "a sender given to a name made earlier",
      {
        "a.ts": `import { tell } from "./tell";\nlet say;\nsay = tell;\nsay("x");`,
      },
      "a.ts:3 hands on tell",
    ],
    [
      "a function that posts given to a name made earlier",
      {
        "a.ts": `import { tell } from "./tell";\nlet say;\nsay = () => tell("x");\nsay();`,
      },
      "a.ts:3 hands on tell",
    ],
    [
      "a function another one made, handed to a call",
      {
        "make.ts": MAKE,
        "a.ts": `import { make } from "./make";\nqueue.push(make("x"));`,
      },
      "a.ts:2 hands on make",
    ],
    [
      "what makes a function that posts, handed to a call",
      {
        "make.ts": MAKE,
        "a.ts": `import { make } from "./make";\nqueue.push(make);`,
      },
      "a.ts:2 hands on make",
    ],
    [
      "the path of a file that posts, handed to a call",
      { "a.ts": `new Worker("./tell");` },
      "a.ts:1 hands on ./tell",
    ],
    [
      "a sender picked from two",
      {
        "a.ts": `import { tell } from "./tell";\nconst say = quiet ? nothing : tell;\nsay("x");`,
      },
      "a.ts:2 hands on tell",
    ],
    [
      "a sender taken apart into a name made earlier",
      {
        "a.ts": `import { tell } from "./tell";\nrun({ post: tell });`,
        "b.ts": `export function run(deps) {\n  let say;\n  ({ post: say } = deps);\n  say("x");\n}`,
      },
      "b.ts:3 hands on post",
    ],
    [
      "an import made while running and kept under no name",
      { "a.ts": `(await import("./tell")).tell("x");` },
      "a.ts:1 hands on ./tell",
    ],
    [
      "a file required whole",
      { "a.ts": `run(require("./tell"));` },
      "a.ts:1 hands on ./tell",
    ],
    [
      "every name of a file passed along",
      {
        "index.ts": `export * from "./tell";`,
        "a.ts": `import { tell } from "./index";\ntell("x");`,
      },
      "index.ts:1 hands on ./tell",
    ],
    [
      "a file passed along whole under a name",
      { "index.ts": `export * as telling from "./tell";` },
      "index.ts:1 hands on ./tell",
    ],
    [
      "an address a function gives back",
      {
        "hook.ts": HOOK,
        "a.ts": `import { HOOK } from "./hook";\nconst where = () => HOOK;\nfetch(where());`,
      },
      "a.ts:2 hands on HOOK",
    ],
    [
      "an address given to a name made earlier",
      {
        "a.ts": `let url;\nurl = process.env.SLACK_WEBHOOK_URL;\nfetch(url);`,
      },
      "a.ts:2 hands on SLACK_WEBHOOK_URL",
    ],
    [
      "Slack's own package",
      {
        "a.ts": `import { IncomingWebhook } from "@slack/webhook";\nnew IncomingWebhook(url).send("x");`,
      },
      "a.ts:1 hands on @slack/webhook",
    ],
  ])("names %s, which it does not follow", (_shape, files, handed) => {
    const found = sendersIn({ "client.ts": CLIENT, "tell.ts": TELL, ...files });
    expect(found.unfollowed).toContain(handed);
  });

  it("names nothing where a sender or an address is only looked at", () => {
    const found = sendersIn({
      "client.ts": CLIENT,
      "tell.ts": TELL,
      "a.ts": `import { tell } from "./tell";
type Tell = typeof tell;
interface Reply { response_url: string }
if (tell && process.env.SLACK_WEBHOOK_URL !== undefined) tell("x");`,
    });
    expect(found.unfollowed).toEqual([]);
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
