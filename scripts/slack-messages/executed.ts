import { readFileSync, readdirSync } from "node:fs";
import { SourceMap, type SourceMapPayload } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { CODE_FILE, type Spot } from "./senders";

interface Range {
  startOffset: number;
  endOffset: number;
  count: number;
}

interface Coverage {
  result: { url: string; functions: { ranges: Range[] }[] }[];
  "source-map-cache"?: Record<
    string,
    { lineLengths: number[]; data: SourceMapPayload | null }
  >;
}

export interface Executed {
  ran: (spot: Spot) => boolean;
  loaded: (file: string) => boolean;
}

const nameOf = ({ line, column }: { line: number; column: number }) =>
  `${line}:${column}`;

export function readExecuted(folder: string, root: string): Executed {
  const byFile = new Map<string, Set<string>>();
  for (const name of readdirSync(folder)) {
    const coverage = JSON.parse(
      readFileSync(join(folder, name), "utf8"),
    ) as Coverage;
    for (const { url, functions } of coverage.result) {
      const file = fileWithin(root, url);
      if (!file) continue;
      const map = coverage["source-map-cache"]?.[url];
      if (!map?.data && /\.[mc]?tsx?$/.test(file)) {
        throw new Error(
          `${file} ran without a source map, so what it ran cannot be told.`,
        );
      }
      const spots = byFile.get(file) ?? new Set<string>();
      byFile.set(file, spots);
      addSpotsRun(
        spots,
        map?.data ? new SourceMap(map.data) : null,
        map?.data ? map.lineLengths : lineLengthsOf(join(root, file)),
        functions.flatMap((one) => one.ranges),
      );
    }
  }
  if (byFile.size === 0) {
    throw new Error("No file of this repository was seen to run.");
  }
  return {
    ran: (spot) => byFile.get(spot.file)?.has(nameOf(spot)) ?? false,
    loaded: (file) => byFile.has(file),
  };
}

function fileWithin(root: string, url: string): string | null {
  if (!url.startsWith("file://")) return null;
  const path = relative(root, fileURLToPath(url.split("?")[0]));
  const ours =
    CODE_FILE.test(path) &&
    !path.startsWith("..") &&
    !path.includes("node_modules");
  return ours ? path : null;
}

function lineLengthsOf(path: string): number[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.length);
}

function addSpotsRun(
  spots: Set<string>,
  map: SourceMap | null,
  lineLengths: number[],
  ranges: Range[],
): void {
  const counts = countsByOffset(ranges);
  let offset = 0;
  lineLengths.forEach((length, line) => {
    for (let column = 0; column < length; column += 1) {
      if (counts[offset + column] === 0) continue;
      if (!map) {
        spots.add(nameOf({ line: line + 1, column }));
        continue;
      }
      const entry = map.findEntry(line, column);
      if (!("originalLine" in entry)) continue;
      if (entry.generatedLine !== line || entry.generatedColumn !== column) {
        continue;
      }
      spots.add(
        nameOf({ line: entry.originalLine + 1, column: entry.originalColumn }),
      );
    }
    offset += length + 1;
  });
}

function countsByOffset(ranges: Range[]): number[] {
  const counts: number[] = [];
  const widestFirst = [...ranges].sort(
    (a, b) => b.endOffset - b.startOffset - (a.endOffset - a.startOffset),
  );
  for (const { startOffset, endOffset, count } of widestFirst) {
    for (let at = startOffset; at < endOffset; at += 1) counts[at] = count;
  }
  return counts;
}
