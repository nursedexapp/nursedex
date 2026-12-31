import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { format } from "node:util";
import { APP_SETTINGS, printScenario } from "./app";
import { checkMessages } from "./checks";
import { inTime } from "./in-time";
import { NOW } from "./made-up";
import { keepWaiting, type Message } from "./message";
import { standInForOutside } from "./stand-in";

const ROOT = resolve(__dirname, "../..");
const KEPT = join(ROOT, ".claude", "slack-messages.printed.json");
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

async function everyMessage(said: () => string): Promise<Message[]> {
  const checks = checkMessages(ROOT);
  checks.catch(() => {});
  standInForOutside(NOW);
  Object.assign(process.env, APP_SETTINGS);
  const { alertScenarios, everyCronJobSaysTheSame } = await import("./alerts");
  const { consultingScenarios } = await import("./consulting");
  const app: Message[] = [];
  for (const scenario of [...alertScenarios(), ...consultingScenarios()]) {
    const keys = scenario.posts.map((one) => one.key).join(", ");
    app.push(
      ...(await inTime(`Printing ${keys}`, printScenario(scenario), { said })),
    );
  }
  await everyCronJobSaysTheSame(ROOT, app, said);
  const all = [...(await checks), ...app];
  const keys = all.map((one) => one.key);
  const wrong = keys.filter(
    (key, at) => !KEY.test(key) || keys.indexOf(key) !== at,
  );
  if (wrong.length > 0) {
    throw new Error(
      `These keys are used twice or cannot be: ${wrong.join(", ")}`,
    );
  }
  return all;
}

function keep(messages: Message[]): void {
  const last = existsSync(KEPT)
    ? (JSON.parse(readFileSync(KEPT, "utf8")) as {
        messages: { key: string; waiting?: boolean }[];
      })
    : { messages: [] };
  const kept = { messages: keepWaiting(messages, last.messages) };
  writeFileSync(KEPT, `${JSON.stringify(kept, null, 2)}\n`);
}

async function main(): Promise<void> {
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
  const said: string[] = [];
  for (const way of ["log", "info", "warn", "error"] as const) {
    console[way] = (...spoken: unknown[]) => void said.push(format(...spoken));
  }
  try {
    const messages = await everyMessage(() => said.join("\n"));
    if (process.argv.includes("--write")) keep(messages);
    else process.stdout.write(`${JSON.stringify({ messages }, null, 2)}\n`);
  } catch (err: unknown) {
    process.stderr.write(
      `${said.join("\n")}\nThe Slack messages were not printed: ${err instanceof Error ? err.message : String(err)}\n`,
      () => process.exit(1),
    );
  }
}

void main();
