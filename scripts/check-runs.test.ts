// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readAllCheckRuns, readCheckRunsNamed } from "./check-runs";

type Run = { name: string; status: string; conclusion: string | null };

function commitWith(runs: Run[]) {
  const asked: string[] = [];
  const get = async <T>(path: string): Promise<T> => {
    asked.push(path);
    const query = new URL(path, "https://api.github.com").searchParams;
    const name = query.get("check_name");
    const size = Number(query.get("per_page") ?? 30);
    const page = Number(query.get("page") ?? 1);
    const matching = runs.filter((r) => name === null || r.name === name);
    return {
      total_count: matching.length,
      check_runs: matching.slice((page - 1) * size, page * size),
    } as T;
  };
  return { get, asked };
}

const run = (name: string, conclusion = "success"): Run => ({
  name,
  status: "completed",
  conclusion,
});

const AFTER_THREE_WEEKS_WITHOUT_A_MERGE = [
  ...Array.from({ length: 200 }, () =>
    run("Check every scheduled job still runs"),
  ),
  run("lint, typecheck, test"),
];

describe("readCheckRunsNamed", () => {
  it("finds a required check behind 200 newer results", async () => {
    const { get } = commitWith(AFTER_THREE_WEEKS_WITHOUT_A_MERGE);
    const checks = await readCheckRunsNamed(get, "o/r", "abc", [
      "lint, typecheck, test",
    ]);
    expect(checks).toEqual([run("lint, typecheck, test")]);
  });

  it("reads past the first page of one check's own results", async () => {
    const { get } = commitWith(AFTER_THREE_WEEKS_WITHOUT_A_MERGE);
    const checks = await readCheckRunsNamed(get, "o/r", "abc", [
      "Check every scheduled job still runs",
    ]);
    expect(checks).toHaveLength(200);
  });

  it("asks only for the latest run of each check, by its exact name", async () => {
    const { get, asked } = commitWith([]);
    await readCheckRunsNamed(get, "o/r", "abc", ["a & b", "c"]);
    expect(asked).toHaveLength(2);
    for (const path of asked) expect(path).toContain("filter=latest");
    expect(asked[0]).toContain("check_name=a%20%26%20b");
  });

  it("answers nothing for a check the commit does not have", async () => {
    const { get } = commitWith([run("other")]);
    await expect(
      readCheckRunsNamed(get, "o/r", "abc", ["lint, typecheck, test"]),
    ).resolves.toEqual([]);
  });
});

describe("readAllCheckRuns", () => {
  it("reads past the first page", async () => {
    const { get } = commitWith(AFTER_THREE_WEEKS_WITHOUT_A_MERGE);
    const all = await readAllCheckRuns<Run>(get, "o/r", "abc");
    expect(all).toHaveLength(201);
    expect(all.at(-1)?.name).toBe("lint, typecheck, test");
  });

  it("asks once when everything fits on one page", async () => {
    const { get, asked } = commitWith([run("a")]);
    await readAllCheckRuns(get, "o/r", "abc");
    expect(asked).toHaveLength(1);
  });

  it("refuses a reply with no list rather than reading it as no checks", async () => {
    const noList = async <T>() => ({}) as T;
    await expect(readAllCheckRuns(noList, "o/r", "abc")).rejects.toThrow(
      /no check_runs list/,
    );
    await expect(
      readCheckRunsNamed(noList, "o/r", "abc", ["x"]),
    ).rejects.toThrow(/no check_runs list/);
  });
});

describe("a commit's check results", () => {
  it("are read only through check-runs.ts, which cannot stop at one page", () => {
    const dir = join(process.cwd(), "scripts");
    const LISTS_CHECK_RUNS = /commits\/[^\s"'`]*\/check-runs/;
    const readers = readdirSync(dir)
      .filter((f) => /\.(ts|mjs|js|sh)$/.test(f) && !f.endsWith(".test.ts"))
      .filter((f) => LISTS_CHECK_RUNS.test(readFileSync(join(dir, f), "utf8")));
    expect(readers).toEqual(["check-runs.ts"]);
  });
});
