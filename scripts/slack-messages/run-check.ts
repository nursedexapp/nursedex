import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { standInFetch, standInForOutside, type Answer } from "./stand-in";

const [, , script, answersPath, resultPath, ...args] = process.argv;
const { now, answers } = JSON.parse(readFileSync(answersPath, "utf8")) as {
  now: string;
  answers: Answer[];
};

standInForOutside(now);
const outside = standInFetch(answers);
globalThis.fetch = outside.fetch;
process.on("exit", () => {
  writeFileSync(
    resultPath,
    JSON.stringify({ posted: outside.posted, refused: outside.refused }),
  );
});
process.argv = [process.argv[0], script, ...args];
void import(pathToFileURL(script).href);
