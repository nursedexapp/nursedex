// @vitest-environment node
import "next/dist/server/node-environment-baseline";
import { after } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { slackPost, verifySlackRequest } from "@/lib/slack/client";
import { APP_SETTINGS, printScenario, slackRequest } from "./app";
import { NOW } from "./made-up";
import { alert } from "./message";

const say = (text: string) => slackPost("chat.postMessage", { text });

describe("a route run for the messages it posts", () => {
  beforeEach(() => {
    for (const [name, value] of Object.entries(APP_SETTINGS)) {
      vi.stubEnv(name, value);
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("signs a request from Slack so the app takes it as Slack's own", async () => {
    vi.useFakeTimers({ now: Date.parse(NOW), toFake: ["Date"] });
    const request = slackRequest({ type: "block_actions" });
    const body = await request.text();
    const signature = request.headers.get("x-slack-signature");
    const sentAt = request.headers.get("x-slack-request-timestamp");
    expect(verifySlackRequest(body, signature, sentAt)).toBe(true);
    expect(verifySlackRequest(`${body} `, signature, sentAt)).toBe(false);
  });

  it("keeps what it posts at once, then what it leaves for after its reply", async () => {
    const order: string[] = [];
    const printed = await printScenario({
      posts: [alert("at-once"), alert("after-the-reply")],
      answers: [],
      run: async () => {
        after(async () => {
          order.push("later");
          await say("Later");
        });
        await say("Now");
        order.push("replied");
        return new Response("done");
      },
    });
    expect(printed.map(({ key, payload }) => [key, payload.text])).toEqual([
      ["at-once", "Now"],
      ["after-the-reply", "Later"],
    ]);
    expect(order).toEqual(["replied", "later"]);
  });

  it("gives the real fetch back when the route fails", async () => {
    const before = globalThis.fetch;
    const during: (typeof fetch)[] = [];
    await expect(
      printScenario({
        posts: [alert("never-sent")],
        answers: [],
        run: async () => {
          during.push(globalThis.fetch);
          throw new Error("The route failed");
        },
      }),
    ).rejects.toThrow("The route failed");
    expect(during[0]).not.toBe(before);
    expect(globalThis.fetch).toBe(before);
  });

  it("fails with the route's reply where it posts nothing", async () => {
    await expect(
      printScenario({
        posts: [alert("never-sent")],
        answers: [],
        run: async () => new Response("Not signed in", { status: 401 }),
      }),
    ).rejects.toThrow("401 Not signed in");
  });
});
