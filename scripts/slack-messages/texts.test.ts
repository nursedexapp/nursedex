// @vitest-environment node
import { expect, it } from "vitest";
import { textsIn } from "./texts";

const CODE = `const quoted = 'The nightly copy did not run';
const filled = \`The weekly copy \${"x"} did not finish\`;`;

it.each(["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"])(
  "reads the words of a .%s file however they are quoted",
  (ending) => {
    expect(textsIn(`scripts/copy.${ending}`, CODE)).toEqual([
      "The nightly copy did not run",
      "The weekly copy",
      "did not finish",
    ]);
  },
);
