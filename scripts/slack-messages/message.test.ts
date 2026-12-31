// @vitest-environment node
import { expect, it } from "vitest";
import { alert, asJson, keepWaiting, nameMessages } from "./message";

const printed = [
  { ...alert("not-reworded"), payload: { text: "Old words" } },
  { ...alert("reworded"), payload: { text: "New words" } },
];

it("keeps the waiting mark of a message printed again, and adds none", () => {
  const again = keepWaiting(printed, [
    { key: "not-reworded", waiting: true },
    { key: "reworded" },
    { key: "no-longer-sent", waiting: true },
  ]);
  expect(again.map(({ key, waiting }) => [key, waiting])).toEqual([
    ["not-reworded", true],
    ["reworded", undefined],
  ]);
  expect(again.map((one) => one.payload)).toEqual(
    printed.map((one) => one.payload),
  );
});

it("writes a picture character or an accent as an escape that reads back the same", () => {
  const text = "\u{1F7E1} Ren\u00e9e: 3 \u2192 4\nDone";
  const written = asJson({ text });
  expect(written).toBe(
    '{\n  "text": "\\ud83d\\udfe1 Ren\\u00e9e: 3 \\u2192 4\\nDone"\n}\n',
  );
  expect(JSON.parse(written)).toEqual({ text });
});

it("fails, naming the message, where one posts nothing", () => {
  expect(() => nameMessages([alert("went-quiet")], [], [], "")).toThrow(
    "Printing went-quiet should post 1 and posted 0",
  );
});

it("fails, naming the address, where a message asks for something not made up", () => {
  expect(() =>
    nameMessages(
      [alert("reads-more")],
      [{ text: "Words" }],
      ["GET https://example.com/more"],
      "",
    ),
  ).toThrow("GET https://example.com/more");
});
