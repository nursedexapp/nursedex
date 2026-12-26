// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import {
  parseMigrationList,
  detectDrift,
  classifyDrift,
  formatDriftReport,
  runDriftCheck,
  type CliReply,
} from "./migration-drift";

// The Supabase CLI prints progress lines before the JSON payload.
const LOG_PREAMBLE = [
  "WARN: config section [inbucket] is deprecated.",
  "Initialising login role...",
  "Connecting to remote database...",
].join("\n");

function payload(migrations: unknown[]): string {
  return `${LOG_PREAMBLE}\n${JSON.stringify({
    migrations,
    message: "Migrations listed",
  })}\n`;
}

const replies = (...list: Array<string | CliReply>) => {
  const queue = list.map((r) =>
    typeof r === "string" ? { stdout: r, exitCode: 0 } : r,
  );
  return vi.fn(async () => (queue.length > 1 ? queue.shift()! : queue[0]));
};

const REFUSED: CliReply = {
  stdout:
    '{"_tag":"Error","error":{"code":"DbConnectError","message":"failed to connect to postgres"}}',
  exitCode: 1,
};

describe("parseMigrationList", () => {
  it("extracts the JSON payload from among the CLI's log lines", () => {
    const rows = parseMigrationList(
      payload([{ local: "001", remote: "001", time: "001" }]),
    );
    expect(rows).toEqual([{ local: "001", remote: "001", time: "001" }]);
  });

  it("throws when the CLI produced no JSON at all", () => {
    // A failed connection prints logs and exits; silently reporting "no drift"
    // here would be worse than useless, it would be a false all-clear.
    expect(() => parseMigrationList(LOG_PREAMBLE)).toThrow(/no JSON payload/i);
  });

  it("throws on a malformed JSON payload", () => {
    expect(() => parseMigrationList("{ not json")).toThrow();
  });

  it("throws when the payload has no migrations array", () => {
    expect(() => parseMigrationList('{"message":"nope"}')).toThrow(
      /migrations/i,
    );
  });
});

describe("detectDrift", () => {
  it("reports no drift when every local migration is applied remotely", () => {
    const report = detectDrift([
      { local: "001", remote: "001" },
      { local: "002", remote: "002" },
    ]);
    expect(report).toEqual({ pending: [], untracked: [], hasDrift: false });
  });

  it("flags a migration that exists locally but was never pushed", () => {
    // The exact shape that let migration 053 ship a live cron writing to a
    // table that did not exist in production.
    const report = detectDrift([
      { local: "052", remote: "052" },
      { local: "053", remote: "" },
    ]);
    expect(report.pending).toEqual(["053"]);
    expect(report.hasDrift).toBe(true);
  });

  it("treats an absent remote key the same as an empty one", () => {
    const report = detectDrift([{ local: "053" }]);
    expect(report.pending).toEqual(["053"]);
    expect(report.hasDrift).toBe(true);
  });

  it("flags a migration applied to production but missing from git", () => {
    const report = detectDrift([{ local: "", remote: "099" }]);
    expect(report.untracked).toEqual(["099"]);
    expect(report.hasDrift).toBe(true);
  });

  it("reports both directions of drift at once", () => {
    const report = detectDrift([
      { local: "001", remote: "001" },
      { local: "053", remote: "" },
      { local: "", remote: "099" },
    ]);
    expect(report).toEqual({
      pending: ["053"],
      untracked: ["099"],
      hasDrift: true,
    });
  });

  it("reports no drift for an empty migration set", () => {
    expect(detectDrift([])).toEqual({
      pending: [],
      untracked: [],
      hasDrift: false,
    });
  });
});

/**
 * Telling a deliberate apply-ahead-of-merge from a hand applied migration
 * (#908).
 *
 * The check runs against main, so a migration applied to production from an
 * unmerged branch reads as untracked. For any migration live code depends on
 * that is the SAFE order, and the old check failed the job on it. An alert
 * that fires on correct behaviour is what teaches people to skim the channel.
 */
describe("classifyDrift", () => {
  const untracked = { pending: [], untracked: ["068"], hasDrift: true };

  it("does not block when the migration is on a branch that has not merged", () => {
    const result = classifyDrift(untracked, () => ["origin/feat/analytics"]);

    expect(result.untracked[0].kind).toBe("ahead-of-main");
    expect(result.untracked[0].branches).toEqual(["origin/feat/analytics"]);
    expect(result.blocking).toBe(false);
    // Still reported: not blocking is not the same as not saying anything.
    expect(result.hasDrift).toBe(true);
  });

  it("blocks when the migration is on no branch at all", () => {
    const result = classifyDrift(untracked, () => []);

    expect(result.untracked[0].kind).toBe("not-in-repo");
    expect(result.blocking).toBe(true);
  });

  // Standing down on a question nobody answered is how a check goes quiet
  // without anyone deciding it should.
  it("blocks when the lookup could not run", () => {
    const result = classifyDrift(untracked, () => null);

    expect(result.untracked[0].kind).toBe("unknown");
    expect(result.blocking).toBe(true);
  });

  it("blocks when the lookup throws, and calls that unknown rather than absent", () => {
    const result = classifyDrift(untracked, () => {
      throw new Error("not a git repository");
    });

    expect(result.untracked[0].kind).toBe("unknown");
    expect(result.blocking).toBe(true);
  });

  // The #518 hazard is unaffected by any of this.
  it("still blocks on a migration committed but never applied", () => {
    const result = classifyDrift(
      { pending: ["043"], untracked: [], hasDrift: true },
      () => ["origin/anything"],
    );

    expect(result.blocking).toBe(true);
  });

  it("blocks when one untracked migration is fine and another is not", () => {
    const result = classifyDrift(
      { pending: [], untracked: ["068", "099"], hasDrift: true },
      (version) => (version === "068" ? ["origin/feat/x"] : []),
    );

    expect(result.blocking).toBe(true);
  });
});

describe("formatDriftReport", () => {
  it("names the pending migrations and how to apply them", () => {
    const msg = formatDriftReport(
      classifyDrift(
        { pending: ["053", "054"], untracked: [], hasDrift: true },
        () => [],
      ),
    );
    expect(msg).toContain("053");
    expect(msg).toContain("054");
    expect(msg).toMatch(/migration list/);
  });

  // The old wording told people to apply a migration after its code was live,
  // which is the order that opens the window this project hit on 2026-09-02.
  it("says a migration live code depends on is applied BEFORE the merge", () => {
    const msg = formatDriftReport(
      classifyDrift(
        { pending: ["053"], untracked: [], hasDrift: true },
        () => [],
      ),
    );
    expect(msg).toMatch(/before its pull request merges/i);
    // Production no longer takes new code the moment a PR merges: Promote
    // holds it while this check is red (#1118).
    expect(msg).not.toMatch(/the\s+moment a PR merges/i);
  });

  it("names an untracked migration that is still on a branch, and says it clears", () => {
    const msg = formatDriftReport(
      classifyDrift({ pending: [], untracked: ["068"], hasDrift: true }, () => [
        "origin/feat/analytics",
      ]),
    );
    expect(msg).toContain("068");
    expect(msg).toContain("origin/feat/analytics");
    expect(msg).toMatch(/no action needed/i);
    expect(msg).not.toMatch(/drift detected/i);
  });

  it("names an untracked migration that is on no branch as something to fix", () => {
    const msg = formatDriftReport(
      classifyDrift(
        { pending: [], untracked: ["099"], hasDrift: true },
        () => [],
      ),
    );
    expect(msg).toContain("099");
    expect(msg).toMatch(/no branch in this repository/i);
  });

  it("says plainly when the lookup could not run, rather than excusing it", () => {
    const msg = formatDriftReport(
      classifyDrift(
        { pending: [], untracked: ["099"], hasDrift: true },
        () => null,
      ),
    );
    expect(msg).toMatch(/not an all clear/i);
    expect(msg).toMatch(/fetch-depth/);
  });

  it("says so plainly when there is no drift", () => {
    const msg = formatDriftReport(
      classifyDrift({ pending: [], untracked: [], hasDrift: false }, () => []),
    );
    expect(msg).toMatch(/in sync/i);
  });
});

/**
 * The alert path (#816).
 *
 * Until this existed, a drift failure was a red job in the Actions tab and
 * nothing else. That is the same shape as the gap the check was written to
 * close: migration 043 sat merged and unapplied in production for weeks
 * because nothing said so (#518). A signal only visible to somebody who goes
 * looking is not a signal (L13).
 */
describe("runDriftCheck", () => {
  const IN_SYNC = payload([{ local: "001", remote: "001", time: "001" }]);
  const DRIFTED = payload([{ local: "043", remote: null, time: "043" }]);

  function spyAnnounce() {
    const calls: Array<{ title: string; report: string }> = [];
    return {
      calls,
      impl: async (args: { title: string; report: string }) => {
        calls.push(args);
      },
    };
  }

  it("stays quiet and exits zero when production is in sync", async () => {
    const announce = spyAnnounce();
    const log: string[] = [];

    const code = await runDriftCheck({
      readList: replies(IN_SYNC),
      sleep: async () => {},
      runUrl: "https://github.com/o/r/actions/runs/1",
      announceImpl: announce.impl,
      token: "xoxb-test",
      log: (m) => log.push(m),
      // Answers nothing, so nothing is excused: these cases assert the
      // behaviour they asserted before the branch lookup existed (#908).
      lookupBranches: () => null,
    });

    expect(code).toBe(0);
    expect(announce.calls).toHaveLength(0);
    expect(log.join("\n")).toMatch(/in sync/i);
  });

  it("posts the drift report and exits non zero when a migration is unapplied", async () => {
    const announce = spyAnnounce();

    const code = await runDriftCheck({
      readList: replies(DRIFTED),
      sleep: async () => {},
      runUrl: "https://github.com/o/r/actions/runs/1",
      announceImpl: announce.impl,
      token: "xoxb-test",
      log: () => {},
      // Answers nothing, so nothing is excused: these cases assert the
      // behaviour they asserted before the branch lookup existed (#908).
      lookupBranches: () => null,
    });

    expect(code).toBe(1);
    expect(announce.calls).toHaveLength(1);
    expect(announce.calls[0].title).toMatch(/drift/i);
    expect(announce.calls[0].report).toContain("043");
  });

  /**
   * A check that could not run and a check that found drift are different
   * failures, and the remedy for each is different: one is a broken job, the
   * other is an unapplied migration. Sharing one message would send whoever
   * reads it to look for a migration that is fine (L11).
   */
  // #1118: Promote now refuses a commit while this check is red, so whoever
  // reads the alert has to know production is held and how to release it.
  it("says production is held, and how to release it, when it finds drift", async () => {
    const announce = spyAnnounce();

    await runDriftCheck({
      readList: replies(DRIFTED),
      sleep: async () => {},
      runUrl: "https://github.com/o/r/actions/runs/1",
      announceImpl: announce.impl,
      token: "xoxb-test",
      log: () => {},
      lookupBranches: () => null,
    });

    const report = announce.calls[0].report;
    expect(report).toMatch(/held/i);
    expect(report).toMatch(/Run workflow/);
    // A migration pasted into the dashboard records no history row, so this
    // check stays red and the release stays held until the row is written.
    expect(report).toMatch(/schema_migrations/);
  });

  it("says production is held when the check could not run either", async () => {
    const announce = spyAnnounce();

    await runDriftCheck({
      readList: replies("failed to connect"),
      sleep: async () => {},
      runUrl: "https://github.com/o/r/actions/runs/1",
      announceImpl: announce.impl,
      token: "xoxb-test",
      log: () => {},
      lookupBranches: () => null,
    });

    expect(announce.calls[0].report).toMatch(/held/i);
  });

  it("alerts with its own wording when the payload is unreadable", async () => {
    const announce = spyAnnounce();

    const code = await runDriftCheck({
      readList: replies("Connecting to remote database...\nfailed to connect"),
      sleep: async () => {},
      runUrl: "https://github.com/o/r/actions/runs/1",
      announceImpl: announce.impl,
      token: "xoxb-test",
      log: () => {},
      // Answers nothing, so nothing is excused: these cases assert the
      // behaviour they asserted before the branch lookup existed (#908).
      lookupBranches: () => null,
    });

    expect(code).toBe(1);
    expect(announce.calls).toHaveLength(1);
    expect(announce.calls[0].title).toMatch(/could not read/i);
    expect(announce.calls[0].title).not.toMatch(/drift detected/i);
    expect(announce.calls[0].report).toMatch(/no JSON payload/i);
  });

  /**
   * The drift is the thing that matters. An alerter that throws would take the
   * job down before it printed the finding it was reporting on.
   */
  it("still exits non zero when the alert itself fails", async () => {
    const log: string[] = [];

    const code = await runDriftCheck({
      readList: replies(DRIFTED),
      sleep: async () => {},
      runUrl: "https://github.com/o/r/actions/runs/1",
      announceImpl: async () => {
        throw new Error("slack unreachable");
      },
      token: "xoxb-test",
      log: (m) => log.push(m),
      // Answers nothing, so nothing is excused: these cases assert the
      // behaviour they asserted before the branch lookup existed (#908).
      lookupBranches: () => null,
    });

    expect(code).toBe(1);
    expect(log.join("\n")).toContain("slack unreachable");
  });
});

describe("runDriftCheck when Supabase refuses the first read", () => {
  const IN_SYNC = payload([{ local: "001", remote: "001", time: "001" }]);

  async function run(readList: () => Promise<CliReply>) {
    const posts: Array<{ title: string; report: string }> = [];
    const lines: string[] = [];
    const sleep = vi.fn(async (_ms: number) => {});
    const code = await runDriftCheck({
      readList,
      sleep,
      runUrl: "https://github.com/o/r/actions/runs/1",
      announceImpl: async (args) => {
        posts.push(args);
      },
      token: "xoxb-test",
      log: (m) => lines.push(m),
      lookupBranches: () => null,
    });
    return { code, posts, log: lines.join("\n"), sleep };
  }

  it("asks once more, and passes quietly when the second read works", async () => {
    const readList = replies(REFUSED, IN_SYNC);
    const { code, posts, log, sleep } = await run(readList);
    expect(code).toBe(0);
    expect(posts).toEqual([]);
    expect(readList).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledOnce();
    expect(log).toMatch(/::warning.*DbConnectError/);
  });

  it("fails after a second refusal, naming Supabase's error in the log and the alert", async () => {
    const readList = replies(REFUSED);
    const { code, posts, log } = await run(readList);
    expect(code).toBe(1);
    expect(readList).toHaveBeenCalledTimes(2);
    expect(posts).toHaveLength(1);
    expect(posts[0].report).toContain(
      "DbConnectError: failed to connect to postgres",
    );
    expect(log).toContain("DbConnectError: failed to connect to postgres");
  });

  it("does not ask again about real drift", async () => {
    const readList = replies(
      payload([{ local: "043", remote: null, time: "043" }]),
    );
    const { code } = await run(readList);
    expect(code).toBe(1);
    expect(readList).toHaveBeenCalledOnce();
  });

  it("does not believe a list from a command that failed", async () => {
    const { code, posts } = await run(
      replies({ stdout: IN_SYNC, exitCode: 3 }),
    );
    expect(code).toBe(1);
    expect(posts[0].report).toContain("exited with code 3");
  });
});

/**
 * The whole decision, end to end, for the case #908 is about: a migration
 * applied to production before its pull request merged.
 */
describe("runDriftCheck and a migration applied ahead of its merge", () => {
  it("exits 0 and posts nothing when the migration is on an unmerged branch", async () => {
    const posts: unknown[] = [];
    const lines: string[] = [];

    const code = await runDriftCheck({
      readList: replies(payload([{ local: "", remote: "068", time: "068" }])),
      sleep: async () => {},
      runUrl: "https://github.com/o/r/actions/runs/1",
      announceImpl: async (args) => {
        posts.push(args);
      },
      token: "xoxb-test",
      log: (m: string) => lines.push(m),
      lookupBranches: () => ["origin/feat/analytics"],
    });

    expect(code).toBe(0);
    expect(posts).toHaveLength(0);
    // It still says what it saw. Not blocking is not the same as not looking.
    expect(lines.join("\n")).toContain("068");
    expect(lines.join("\n")).toContain("origin/feat/analytics");
  });

  it("exits 1 and posts when the migration is on no branch", async () => {
    const posts: unknown[] = [];

    const code = await runDriftCheck({
      readList: replies(payload([{ local: "", remote: "099", time: "099" }])),
      sleep: async () => {},
      runUrl: "https://github.com/o/r/actions/runs/1",
      announceImpl: async (args) => {
        posts.push(args);
      },
      token: "xoxb-test",
      log: () => {},
      lookupBranches: () => [],
    });

    expect(code).toBe(1);
    expect(posts).toHaveLength(1);
  });
});
