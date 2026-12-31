// @vitest-environment node
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { get } from "node:http";
import { expect, it } from "vitest";
import { refuseConnections, standInFetch } from "./stand-in";

it("keeps what would have been posted, and answers as Slack does", async () => {
  const outside = standInFetch([]);
  const reply = await outside.fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    body: JSON.stringify({ channel: "C1", text: "Hello" }),
  });
  expect(await reply.json()).toMatchObject({ ok: true });
  expect(outside.posted).toEqual([{ channel: "C1", text: "Hello" }]);
});

it("refuses an address no message was written to need", async () => {
  const outside = standInFetch([
    { url: "https://api.example.com/a", reply: { body: [] } },
  ]);
  await expect(
    outside.fetch("https://database.example.com/rest"),
  ).rejects.toThrow("https://database.example.com/rest");
  expect(outside.refused).toEqual(["GET https://database.example.com/rest"]);
});

it("refuses an address whose list of made up answers is empty", async () => {
  const outside = standInFetch([
    { method: "PATCH", url: "https://database.example.com/", replies: [] },
  ]);
  await expect(
    outside.fetch("https://database.example.com/rest", { method: "PATCH" }),
  ).rejects.toThrow("no made up answer for PATCH");
  expect(outside.refused).toEqual(["PATCH https://database.example.com/rest"]);
});

it("refuses a Slack method it does not know, rather than losing its words", async () => {
  const outside = standInFetch([]);
  await expect(
    outside.fetch("https://slack.com/api/chat.scheduleMessage", {
      method: "POST",
      body: "{}",
    }),
  ).rejects.toThrow("chat.scheduleMessage");
  expect(outside.refused).toHaveLength(1);
});

it("stops a connection made without fetch", async () => {
  const server = createServer((_req, res) => res.end("reached"));
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  const reach = () =>
    new Promise<string>((done) => {
      get({ port, host: "127.0.0.1", agent: false }, (res) => {
        res.resume();
        done("reached");
      }).on("error", (err) => done(err.message));
    });

  const allowAgain = refuseConnections();
  try {
    expect(await reach()).toContain("The print of Slack messages");
  } finally {
    allowAgain();
  }
  expect(await reach()).toBe("reached");
  await new Promise((closed) => server.close(closed));
});
