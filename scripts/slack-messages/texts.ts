import ts from "typescript";
import { CODE_FILE } from "./senders";

const SHORTEST_TEXT = 12;

export function textsIn(path: string, source: string): string[] {
  const found = CODE_FILE.test(path)
    ? literalsIn(path, source)
    : [...source.matchAll(/"([^"\n]+)"/g)].map((match) => match[1]);
  return found
    .map((text) => text.trim())
    .filter((text) => text.length >= SHORTEST_TEXT && /\S \S/.test(text));
}

function literalsIn(path: string, source: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      found.push(node.text);
    }
    node.forEachChild(visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true));
  return found;
}
