// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  couldNotReadAlert,
  throwIfCliError,
  SupabaseCliError,
} from "./supabase-cli-output";
import { parseMigrationList } from "./migration-drift";
import { parseGrantRows } from "./prod-smoke";
import { parseLegacyHostRows } from "./legacy-host";
import { parseUsageRows } from "./supabase-usage";
import { parseShapeRows } from "./schema-drift";

const CAPTURED_FROM_CLI_2_122_0 =
  '{"_tag":"Error","error":{"code":"DbConnectError","message":"failed to connect to postgres: failed to connect to `host=127.0.0.1 user=u database=postgres`: dial error (connect ECONNREFUSED 127.0.0.1:1)","suggestion":"Make sure your local IP is allowed in Network Restrictions and Network Bans.\\nhttps://supabase.com/dashboard/project/_/database/settings"}}\n';

const READERS: Record<string, (raw: string) => unknown> = {
  "check-migration-drift.ts": parseMigrationList,
  "check-prod-smoke.ts": parseGrantRows,
  "check-legacy-host.ts": parseLegacyHostRows,
  "check-supabase-usage.ts": parseUsageRows,
  "check-schema-drift.ts": parseShapeRows,
};

describe("a failure the Supabase CLI reports as JSON", () => {
  it.each(Object.entries(READERS))(
    "%s says what Supabase said",
    (_script, read) => {
      expect(() => read(CAPTURED_FROM_CLI_2_122_0)).toThrow(
        /DbConnectError: .*ECONNREFUSED/,
      );
    },
  );

  it("is found below the CLI's progress lines", () => {
    expect(() =>
      throwIfCliError(
        `Connecting to remote database...\n${CAPTURED_FROM_CLI_2_122_0}`,
      ),
    ).toThrow(SupabaseCliError);
  });

  it("is found when the CLI prints it over several lines", () => {
    const pretty = JSON.stringify(
      JSON.parse(CAPTURED_FROM_CLI_2_122_0),
      null,
      2,
    );
    expect(() => throwIfCliError(pretty)).toThrow(SupabaseCliError);
  });

  it("is still an error when it carries no code or message", () => {
    expect(() => throwIfCliError('{"_tag":"Error"}')).toThrow(SupabaseCliError);
  });

  it("is not seen in a healthy reply", () => {
    for (const healthy of [
      '{"migrations":[],"message":"Migrations listed"}',
      '[{"name":"Error"}]',
      '{"rows":[{"_tag":"Error"}]}',
      "",
    ]) {
      expect(() => throwIfCliError(healthy)).not.toThrow();
    }
  });
});

describe("the scripts CI feeds with the CLI's JSON", () => {
  it("are each covered above", () => {
    const dir = join(process.cwd(), ".github/workflows");
    const fed = new Set<string>();
    for (const file of readdirSync(dir)) {
      const text = readFileSync(join(dir, file), "utf8");
      if (!text.includes("output-format json")) continue;
      for (const [, script] of text.matchAll(/scripts\/(check-[\w-]+\.ts)/g)) {
        fed.add(script);
      }
    }
    fed.delete("check-supabase-exclusions.ts");
    expect([...fed].sort()).toEqual(Object.keys(READERS).sort());
  });
});

describe("couldNotReadAlert", () => {
  const RUN_URL = "https://github.com/o/r/actions/runs/1";

  it("carries the finding, the next step, the error and a link to the run", () => {
    const { title, report } = couldNotReadAlert({
      check: "migration drift check",
      next: "Run it again.",
      error: "DbConnectError: refused",
      runUrl: RUN_URL,
    });
    expect(title).toBe(
      "*The migration drift check could not read production's database*",
    );
    expect(report).toBe(
      `Run it again.\n\`\`\`DbConnectError: refused\`\`\`\n<${RUN_URL}|View run>`,
    );
  });

  it("keeps a password in the error out of Slack", () => {
    const { report } = couldNotReadAlert({
      check: "x",
      error:
        "cannot parse `postgresql://postgres:hunter2@db.example:5432/postgres`: host=db password=hunter2 user=u",
      runUrl: RUN_URL,
    });
    expect(report).not.toContain("hunter2");
    expect(report).toContain("db.example");
  });

  it.each([
    "postgresql://postgres:hun@ter2@db.example:5432/postgres",
    "host=db.example password='hunter2 ter2' user=u",
    'host=db.example password="hunter2 ter2" user=u',
  ])("keeps an awkward password out of Slack: %s", (error) => {
    const { report } = couldNotReadAlert({
      check: "x",
      error,
      runUrl: RUN_URL,
    });
    expect(report).not.toContain("ter2");
    expect(report).toContain("db.example");
  });

  it("cuts a long error at a word and cannot be broken out of its block", () => {
    const { report } = couldNotReadAlert({
      check: "x",
      error: `a <b> \`\`\` & ${"word ".repeat(300)}`,
      runUrl: RUN_URL,
    });
    const block = report.split("```")[1];
    expect(report.split("```")).toHaveLength(3);
    expect(block).toContain("&lt;b&gt;");
    expect(block.length).toBeLessThanOrEqual(500);
    expect(block).toMatch(/word…$/);
  });

  it("leaves the link out when the run is unknown", () => {
    const { report } = couldNotReadAlert({
      check: "x",
      error: "e",
      runUrl: undefined,
    });
    expect(report).toBe("```e```");
  });
});
