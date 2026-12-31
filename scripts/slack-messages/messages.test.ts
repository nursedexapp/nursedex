// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { readExecuted, type Executed } from "./executed";
import { filesThatShip } from "./repo-files";
import {
  CODE_FILE,
  filesNamingSlackOutsideCode,
  findSenders,
  type Senders,
} from "./senders";
import { textsIn } from "./texts";

interface Message {
  key: string;
  kind: string;
  urgent: boolean;
  waiting?: boolean;
  payload: Record<string, unknown>;
}

const ROOT = process.cwd();
const PRINT = "scripts/print-slack-messages.mjs";
const AGAIN =
  "Run `npm run slack:messages` and commit .claude/slack-messages.printed.json with the change.";

const declared = readJson<{ print: string[]; files: string[] }>(
  ".claude/slack-messages.json",
);
const kept = readJson<{ messages: Message[] }>(
  ".claude/slack-messages.printed.json",
).messages;

let temporary: string;
let printed: Message[];
let executed: Executed;
let files: Map<string, string>;
let senders: Senders;

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(join(ROOT, path), "utf8")) as T;
}

function notRun({ places }: Senders): string[] {
  return places.flatMap((place) =>
    [place, ...place.choices]
      .filter((spot) => !executed.ran(spot))
      .map((spot) => `${spot.file}:${spot.line} (${place.calls})`),
  );
}

beforeAll(() => {
  temporary = realpathSync(mkdtempSync(join(tmpdir(), "slack-messages-")));
  const coverage = join(temporary, "coverage");
  mkdirSync(coverage);
  const [command, ...args] = declared.print;
  const run = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NODE_V8_COVERAGE: coverage },
    maxBuffer: 8 * 1024 * 1024,
    timeout: 55_000,
    killSignal: "SIGKILL",
  });
  if (run.status !== 0) {
    const why = run.error?.message ?? `it ended with ${run.status}`;
    throw new Error(
      `The print failed: ${why}. It had printed:\n${run.stderr}${run.stdout.slice(-2000)}`,
    );
  }
  printed = (JSON.parse(run.stdout) as { messages: Message[] }).messages;
  executed = readExecuted(coverage, ROOT);
  files = filesThatShip(ROOT);
  senders = findSenders(files);
}, 60_000);

afterAll(() => {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
});

it("prints the messages kept beside the code, word for word", () => {
  const before = new Map(
    kept.map(({ waiting: _waiting, ...sent }) => [
      sent.key,
      JSON.stringify(sent),
    ]),
  );
  const now = new Map(printed.map((one) => [one.key, JSON.stringify(one)]));
  const differs = [
    ...[...now]
      .filter(([key]) => !before.has(key))
      .map(([key]) => `${key} is new`),
    ...[...before.keys()]
      .filter((key) => !now.has(key))
      .map((key) => `${key} is no longer sent`),
    ...[...now]
      .filter(([key, sent]) => before.has(key) && before.get(key) !== sent)
      .map(([key]) => `${key} changed`),
  ];
  expect(differs, AGAIN).toEqual([]);
});

it("runs every place in the code that posts to Slack", () => {
  expect(senders.places.length).toBeGreaterThan(0);
  expect(
    notRun(senders),
    "Each of these posts to Slack, or picks the words of a post, and no printed message comes from it. Add one under scripts/slack-messages.",
  ).toEqual([]);
  expect(
    senders.unfollowed,
    "Each of these hands on something that posts to Slack in a way scripts/slack-messages/senders.ts does not follow. Call it by its name, or teach that file the shape.",
  ).toEqual([]);
  expect(filesNamingSlackOutsideCode(files)).toEqual([]);
});

it("notices a new script that posts, before anybody prints its message", () => {
  const more = new Map(files).set(
    "scripts/check-something-new.ts",
    `import { announce } from "./slack-alert";
announce({ title: "Something new broke", report: "", token: undefined });`,
  );
  expect(notRun(findSenders(more))).toEqual([
    "scripts/check-something-new.ts:2 (announce)",
  ]);
});

it("declares every file whose words reach a message", () => {
  const sent = JSON.stringify(printed.map((one) => one.payload));
  const wording = [...files]
    .filter(([path, text]) =>
      textsIn(path, text).some((words) =>
        sent.includes(JSON.stringify(words).slice(1, -1)),
      ),
    )
    .filter(([path]) => executed.loaded(path) || !CODE_FILE.test(path))
    .map(([path]) => path);
  const sending = senders.places.map((place) => place.file);
  const missing = [...new Set([...wording, ...sending])].filter(
    (path) => !declared.files.includes(path),
  );
  expect(
    missing.sort(),
    "Each of these words a Slack message. List it under files in .claude/slack-messages.json.",
  ).toEqual([]);
  expect(declared.files.filter((path) => !existsSync(path))).toEqual([]);
});

it("holds no address or phone number but made up ones", () => {
  const sent = JSON.stringify(kept);
  const addresses = sent.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [];
  expect(addresses.length).toBeGreaterThan(0);
  expect(addresses.filter((one) => !one.endsWith("@example.com"))).toEqual([]);
  expect(
    sent.match(/(\+1[ .-]?)?(\(\d{3}\) ?|\b\d{3}[ .-])\d{3}[ .-]\d{4}\b/g),
  ).toBeNull();
});

it("says what is missing where the packages are not installed", () => {
  const elsewhere = join(temporary, "scripts");
  mkdirSync(elsewhere);
  copyFileSync(join(ROOT, PRINT), join(temporary, PRINT));
  const run = spawnSync(process.execPath, [join(temporary, PRINT)], {
    cwd: temporary,
    encoding: "utf8",
  });
  expect(run.status).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain("npm ci");
});
