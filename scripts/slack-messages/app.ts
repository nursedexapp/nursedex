import "next/dist/server/node-environment-baseline";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import type { AfterContext } from "next/dist/server/after/after-context";
import {
  workAsyncStorage,
  type WorkStore,
} from "next/dist/server/app-render/work-async-storage.external";
import {
  workUnitAsyncStorage,
  type WorkUnitStore,
} from "next/dist/server/app-render/work-unit-async-storage.external";
import { DATABASE, NOW, SECRET } from "./made-up";
import { nameMessages, type Expected, type Message } from "./message";
import { standInFetch, type Answer } from "./stand-in";

export interface Scenario {
  posts: Expected[];
  answers: Answer[];
  run: () => Promise<Response>;
}

const SITE = "https://nursedex.com";

export const APP_SETTINGS: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: DATABASE,
  SUPABASE_SECRET_KEY: SECRET,
  SLACK_BOT_TOKEN: SECRET,
  SLACK_SIGNING_SECRET: SECRET,
  CRON_SECRET: SECRET,
  ADMIN_SECRET: SECRET,
  GITHUB_TOKEN: SECRET,
  ANTHROPIC_API_KEY: SECRET,
  STRIPE_SECRET_KEY: SECRET,
  STRIPE_WEBHOOK_SECRET: SECRET,
  SENTRY_AUTH_TOKEN: SECRET,
  SENTRY_ORG: "example",
  SENTRY_PROJECT: "example",
};

export function table(name: string): string {
  return `${DATABASE}/rest/v1/${name}`;
}

export async function printScenario(scenario: Scenario): Promise<Message[]> {
  const outside = standInFetch(scenario.answers);
  const before = globalThis.fetch;
  globalThis.fetch = outside.fetch;
  let said: string;
  try {
    const reply = await withRequestScope(scenario.run);
    said = `${reply.status} ${await reply.text()}`;
  } finally {
    globalThis.fetch = before;
  }
  return nameMessages(scenario.posts, outside.posted, outside.refused, said);
}

async function withRequestScope(
  run: () => Promise<Response>,
): Promise<Response> {
  const later: (() => unknown)[] = [];
  const afterContext = {
    after: (task: unknown) => {
      later.push(typeof task === "function" ? () => task() : () => task);
    },
  } as unknown as AfterContext;
  return workAsyncStorage.run({ afterContext } as WorkStore, () =>
    workUnitAsyncStorage.run({ type: "request" } as WorkUnitStore, async () => {
      const reply = await run();
      for (const task of later) await task();
      return reply;
    }),
  );
}

export function cronRequest(path: string): NextRequest {
  return new NextRequest(`${SITE}/api/cron/${path}`, {
    headers: { authorization: `Bearer ${SECRET}` },
  });
}

export function adminRequest(path: string, body?: unknown): NextRequest {
  return new NextRequest(`${SITE}${path}`, {
    method: "POST",
    headers: { "x-admin-secret": SECRET },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function slackRequest(payload: unknown): NextRequest {
  const body = new URLSearchParams({
    payload: JSON.stringify(payload),
  }).toString();
  const timestamp = String(Date.parse(NOW) / 1000);
  const signature = createHmac("sha256", SECRET)
    .update(`v0:${timestamp}:${body}`)
    .digest("hex");
  return new NextRequest(`${SITE}/api/slack/interactivity`, {
    method: "POST",
    headers: {
      "x-slack-signature": `v0=${signature}`,
      "x-slack-request-timestamp": timestamp,
    },
    body,
  });
}
