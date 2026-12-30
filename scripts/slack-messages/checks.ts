import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { LEGACY_SUPABASE_HOST, legacyHealthUrl } from "../legacy-host";
import {
  CRITICAL_TABLE_GRANTS,
  FUNCTION_GRANTS,
  type GrantRow,
} from "../prod-smoke";
import { SLACK_REPORT_LIMIT } from "../ci-failure-report";
import { daysAgo, NOW, REPOSITORY, RUN_ID, SECRET, words } from "./made-up";
import {
  alert,
  digest,
  nameMessages,
  type Expected,
  type Message,
} from "./message";
import type { Answer, Payload } from "./stand-in";

interface CheckRun {
  posts: Expected;
  script: string;
  args?: string[];
  stdin?: string;
  env?: Record<string, string>;
  answers?: Answer[];
  files?: Record<string, string>;
  commands?: Record<string, string>;
}

const GITHUB = `https://api.github.com/repos/${REPOSITORY}`;
const HEARTBEATS = "https://nursedex.com/api/internal/job-heartbeats";
const WORKFLOWS = join(".github", "workflows");

export async function checkMessages(root: string): Promise<Message[]> {
  const { longCliReply } = JSON.parse(
    readFileSync(
      join(root, "docs/design/unreadable-check-alerts.json"),
      "utf8",
    ),
  ) as { longCliReply: string };

  const runs = [
    ...migrationDrift(longCliReply),
    ...usage(longCliReply),
    permissions(),
    legacyHost(),
    stalePullRequests(),
    ...scheduledJobs(),
    ...schemaDrift(),
    ...failedRuns(root),
  ];
  return Promise.all(runs.map((run) => runCheck(root, run)));
}

async function runCheck(root: string, run: CheckRun): Promise<Message> {
  const folder = mkdtempSync(join(tmpdir(), "slack-check-"));
  try {
    const workplace = join(folder, "workplace");
    const commands = join(folder, "commands");
    const answers = join(folder, "answers.json");
    const result = join(folder, "result.json");
    mkdirSync(workplace);
    mkdirSync(commands);
    for (const [path, text] of Object.entries(run.files ?? {})) {
      mkdirSync(dirname(join(workplace, path)), { recursive: true });
      writeFileSync(join(workplace, path), text);
    }
    for (const [name, script] of Object.entries(run.commands ?? {})) {
      writeFileSync(join(commands, name), `#!/bin/sh\n${script}\n`, {
        mode: 0o755,
      });
    }
    writeFileSync(
      answers,
      JSON.stringify({ now: NOW, answers: run.answers ?? [] }),
    );

    const said = await runToEnd(
      [
        "--import",
        pathToFileURL(require.resolve("tsx")).href,
        join(root, "scripts/slack-messages/run-check.ts"),
        join(root, "scripts", run.script),
        answers,
        result,
        ...(run.args ?? []),
      ],
      workplace,
      {
        ...process.env,
        ...run.env,
        PATH: `${commands}:/usr/bin:/bin`,
        SLACK_BOT_TOKEN: SECRET,
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_RUN_ID: RUN_ID,
        GITHUB_TOKEN: SECRET,
      },
      run.stdin ?? "",
    );
    if (!existsSync(result)) {
      throw new Error(`Printing ${run.posts.key} did not finish.\n${said}`);
    }
    const { posted, refused } = JSON.parse(readFileSync(result, "utf8")) as {
      posted: Payload[];
      refused: string[];
    };
    return nameMessages([run.posts], posted, refused, said)[0];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function runToEnd(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  stdin: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env });
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (said += chunk.toString()));
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", () => resolve(said));
    child.stdin.end(stdin);
  });
}

function migrationDrift(longCliReply: string): CheckRun[] {
  const migrations = JSON.stringify({
    migrations: [
      ...["101", "102", "103", "104", "105", "106"].map((local) => ({ local })),
      ...["107", "108", "109", "110", "111", "112"].map((remote) => ({
        remote,
      })),
    ],
  });
  const branches = [
    "feat/remember-the-search-a-family-saved-last",
    "fix/show-the-photo-a-nurse-uploaded-first",
  ];
  const script = "check-migration-drift.ts";
  const list = `printf '%s\\n' '${migrations}'`;
  return [
    {
      posts: alert("migration-drift-unreadable"),
      script,
      commands: {
        supabase: `cat <<'REPLY'\n${longCliReply}\nREPLY\nexit 1`,
      },
    },
    {
      posts: alert("migration-drift"),
      script,
      commands: {
        supabase: list,
        git: [
          'if [ "$1" = for-each-ref ]; then',
          `  printf '%s\\n' origin origin/main ${branches.map((one) => `origin/${one}`).join(" ")}`,
          "else",
          "  printf 'supabase/migrations/%s_made_up.sql\\n' 107 108 109",
          "fi",
        ].join("\n"),
      },
    },
    {
      posts: alert("migration-drift-branches-unread"),
      script,
      commands: { supabase: list, git: "exit 128" },
    },
  ];
}

function usage(longCliReply: string): CheckRun[] {
  const script = "check-supabase-usage.ts";
  return [
    { posts: alert("usage-unreadable"), script, stdin: longCliReply },
    {
      posts: alert("usage-near-limit"),
      script,
      stdin: JSON.stringify([
        { database_bytes: "8482560409", storage_bytes: "106300440576" },
      ]),
    },
  ];
}

function permissions(): CheckRun {
  const [, ...stillThere] = Object.entries(FUNCTION_GRANTS);
  const functions = stillThere.flatMap(([name, want]) =>
    (["anon", "authenticated"] as const).map((role): GrantRow => ({
      kind: "function",
      name,
      role,
      privilege: "EXECUTE",
      granted: !want[role],
    })),
  );
  const [, ...tablesStillThere] = CRITICAL_TABLE_GRANTS;
  const tables = tablesStillThere.map((want): GrantRow => ({
    kind: "table",
    name: want.table,
    role: want.role,
    privilege: want.privilege,
    granted: false,
  }));
  const undeclared: GrantRow = {
    kind: "function",
    name: "copy_the_saved_searches_of_a_family",
    role: "anon",
    privilege: "EXECUTE",
    granted: true,
  };
  return {
    posts: alert("permission-check-failed"),
    script: "check-prod-smoke.ts",
    stdin: JSON.stringify([...functions, undeclared, ...tables]),
  };
}

function legacyHost(): CheckRun {
  const images = [1, 2, 3, 4, 5, 6].map(
    (at) =>
      `https://${LEGACY_SUPABASE_HOST}/storage/v1/object/public/blog-images/posts/how-to-choose-a-night-nurse-for-a-newborn-part-${at}.webp`,
  );
  return {
    posts: alert("legacy-host-failed"),
    script: "check-legacy-host.ts",
    stdin: JSON.stringify(
      images.map((cover_image_url) => ({ cover_image_url })),
    ),
    answers: [
      {
        url: images[0],
        fails: `getaddrinfo ENOTFOUND ${LEGACY_SUPABASE_HOST}`,
      },
      ...images.slice(1).map((url) => ({ url, reply: { status: 404 } })),
      { url: legacyHealthUrl(), reply: { status: 502 } },
    ],
  };
}

function stalePullRequests(): CheckRun {
  const outcomes = [
    { status: "completed", conclusion: "failure" },
    { status: "in_progress", conclusion: null },
    { status: "completed", conclusion: "success" },
    null,
    { status: "completed", conclusion: "timed_out" },
    { status: "completed", conclusion: "success" },
    { status: "completed", conclusion: "failure" },
    { status: "completed", conclusion: "success" },
  ];
  const pulls = outcomes.map((_, at) => ({
    number: 1401 + at,
    title: words(256 - at),
    html_url: `https://github.com/${REPOSITORY}/pull/${1401 + at}`,
    created_at: daysAgo(120 - at),
    draft: false,
    user:
      at < 6
        ? { login: "maya-ortiz-example", type: "User" }
        : { login: "dependabot[bot]", type: "Bot" },
    head: { sha: `commit-${at}` },
  }));
  return {
    posts: digest("stale-pull-requests"),
    script: "check-stale-prs.ts",
    answers: [
      { url: `${GITHUB}/pulls?`, reply: { body: pulls } },
      ...outcomes.map((run, at) => ({
        url: `${GITHUB}/commits/commit-${at}/check-runs`,
        reply: { body: run ? { check_runs: [run] } : {} },
      })),
    ],
  };
}

interface MadeUpWorkflow {
  name: string;
  runs: Payload[];
  jobs?: Answer["reply"];
  note?: string;
}

function scheduledJobs(): CheckRun[] {
  const run = (conclusion: string, days: number, id = 900): Payload => ({
    id,
    event: "schedule",
    conclusion,
    created_at: daysAgo(days),
    updated_at: daysAgo(days),
  });
  const refused = { body: { jobs: [{ id: 77, steps: [] }] } };
  const failing = [run("failure", 1), run("success", 45)];
  const overdue: Record<string, MadeUpWorkflow> = {
    "never-dispatched.yml": { name: "Never Dispatched", runs: [] },
    "stopped.yml": { name: "Stopped Firing", runs: [run("success", 45)] },
    "unread.yml": {
      name: "Steps Unread",
      runs: failing,
      jobs: { status: 404, body: { message: "Not Found" } },
    },
    "no-runner.yml": {
      name: "No Runner Free",
      runs: failing,
      jobs: refused,
      note: "The job was not acquired by Runner of type hosted even after multiple attempts",
    },
    "account.yml": {
      name: "Account Refused",
      runs: failing,
      jobs: refused,
      note: "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings",
    },
    "other-refusal.yml": {
      name: "Refused For Another Reason",
      runs: failing,
      jobs: refused,
      note: words(300),
    },
    "unstated.yml": {
      name: "Refused In Silence",
      runs: failing,
      jobs: refused,
    },
    "broken.yml": {
      name: "Broken Job",
      runs: failing,
      jobs: { body: { jobs: [{ id: 77, steps: [{}] }] } },
    },
    "long-failing.yml": {
      name: "Failing For Months",
      runs: Array.from({ length: 100 }, (_, at) => run("failure", at + 1)),
      jobs: { body: { jobs: [{ id: 77, steps: [{}] }] } },
    },
    "watchdog.yml": { name: "Job Watchdog", runs: [run("failure", 45)] },
  };
  const beats = (last: string, took: number) => ({
    jobs: [
      {
        job_name: "publish-scheduled-posts",
        first_seen_at: daysAgo(200),
        last_success_at: last,
        last_duration_ms: 4_000,
      },
      {
        job_name: "consulting-invoice",
        first_seen_at: daysAgo(200),
        last_success_at: daysAgo(0),
        last_duration_ms: took,
      },
    ],
  });
  const healthy = {
    "watchdog.yml": { name: "Job Watchdog", runs: [run("success", 0)] },
  };
  return [
    watchdog("scheduled-jobs-overdue", overdue, {
      body: beats(daysAgo(45), 58_900),
    }),
    watchdog(
      "scheduled-jobs-watchdog-never-ran",
      { "watchdog.yml": { name: "Job Watchdog", runs: [] } },
      { body: beats(daysAgo(0), 4_000) },
    ),
    watchdog("scheduled-jobs-near-budget", healthy, {
      body: beats(daysAgo(0), 58_900),
    }),
    watchdog("scheduled-jobs-unreadable", healthy, {
      status: 503,
      body: words(400),
    }),
  ];
}

function watchdog(
  key: string,
  workflows: Record<string, MadeUpWorkflow>,
  heartbeats: Answer["reply"],
): CheckRun {
  const crons = ["publish-scheduled-posts", "consulting-invoice"];
  const answers = Object.entries(workflows).flatMap(
    ([file, { runs }], at): Answer[] => [
      {
        url: `${GITHUB}/actions/workflows/${file}/runs`,
        reply: {
          body: {
            workflow_runs: runs.map((one) => ({ ...one, id: 900 + at })),
          },
        },
      },
      {
        url: `${GITHUB}/actions/workflows/${file}`,
        reply: { body: { created_at: daysAgo(200) } },
      },
    ],
  );
  const looks = Object.values(workflows).flatMap(
    ({ jobs, note }, at): Answer[] => {
      const first = (jobs?.body as { jobs?: { id: number }[] } | undefined)
        ?.jobs?.[0];
      const id = 7000 + at;
      return [
        {
          url: `${GITHUB}/actions/runs/${900 + at}/jobs`,
          reply: first ? { body: { jobs: [{ ...first, id }] } } : jobs,
        },
        {
          url: `${GITHUB}/check-runs/${id}/annotations`,
          reply: { body: note ? [{ message: note }] : [] },
        },
      ];
    },
  );
  return {
    posts: alert(key),
    script: "check-scheduled-jobs.ts",
    env: {
      HEARTBEAT_READ_SECRET: SECRET,
      GITHUB_WORKFLOW_REF: `${REPOSITORY}/${WORKFLOWS}/watchdog.yml@refs/heads/main`,
    },
    answers: [...answers, ...looks, { url: HEARTBEATS, reply: heartbeats }],
    files: {
      ...Object.fromEntries(
        Object.entries(workflows).map(([file, { name }]) => [
          join(WORKFLOWS, file),
          `name: ${name}\non:\n  schedule:\n    - cron: "0 6 * * *"\n`,
        ]),
      ),
      "vercel.json": JSON.stringify({
        crons: crons.map((name) => ({
          path: `/api/cron/${name}`,
          schedule: "0 13 * * *",
        })),
      }),
      ...Object.fromEntries(
        crons.map((name) => [
          `src/app/api/cron/${name}/route.ts`,
          "export const maxDuration = 60;\n",
        ]),
      ),
    },
  };
}

function schemaDrift(): CheckRun[] {
  const rows = (detail: string, prefix: string) => [
    ...Array.from({ length: 6 }, (_, at) => ({
      kind: "column",
      name: `saved_searches.${prefix}_${at}`,
      detail: `text, not null, default '${prefix}'`,
    })),
    ...Array.from({ length: 6 }, (_, at) => ({
      kind: "policy",
      name: `A family reads only the searches it saved itself, part ${at + 1}`,
      detail,
    })),
  ];
  const run = (key: string, env: Record<string, string>): CheckRun => ({
    posts: alert(key),
    script: "check-schema-drift.ts",
    args: ["from-migrations.json", "production.json"],
    env,
    files: {
      "from-migrations.json": JSON.stringify(
        rows(
          "SELECT to authenticated using (family_user_id = auth.uid())",
          "a",
        ),
      ),
      "production.json": JSON.stringify(
        rows("SELECT to public using (true)", "b"),
      ),
    },
  });
  return [
    run("schema-drift-observed", {}),
    run("schema-drift", { SCHEMA_DRIFT_ENFORCE: "1" }),
  ];
}

function failedRuns(root: string): CheckRun[] {
  const log = Array.from(
    { length: 40 },
    (_, at) => `FAIL service ${at + 1}: ${words(100)}`,
  ).join("\n");
  if (log.length <= SLACK_REPORT_LIMIT) {
    throw new Error("The made up log is too short to be cut.");
  }
  return failureTitles(root).flatMap(({ workflow, title }) => [
    {
      posts: alert(`${workflow}-failed`),
      script: "announce-ci-failure.ts",
      args: [title, "run.log"],
      files: { "run.log": log },
    },
    {
      posts: alert(`${workflow}-failed-in-silence`),
      script: "announce-ci-failure.ts",
      args: [title, "run.log"],
      files: { "run.log": "" },
    },
    {
      posts: alert(`${workflow}-failed-without-a-log`),
      script: "announce-ci-failure.ts",
      args: [title, "run.log"],
    },
  ]);
}

function failureTitles(root: string): { workflow: string; title: string }[] {
  const found = readdirSync(join(root, WORKFLOWS))
    .filter((file) => /\.ya?ml$/.test(file))
    .flatMap((file) => {
      const steps = readFileSync(join(root, WORKFLOWS, file), "utf8")
        .split("\n")
        .filter((line) => !/^\s*#/.test(line))
        .filter((line) => line.includes("announce-ci-failure.ts"));
      return steps.map((step, at) => {
        const title = step.match(/announce-ci-failure\.ts\s+"([^"$]+)"/)?.[1];
        if (!title) {
          throw new Error(
            `${file} announces a failure under a title this cannot read: ${step.trim()}`,
          );
        }
        const workflow = file.replace(/\.ya?ml$/, "");
        return {
          workflow: at === 0 ? workflow : `${workflow}-${at + 1}`,
          title,
        };
      });
    });
  if (found.length === 0) {
    throw new Error("No workflow announces a failed run, so none was printed.");
  }
  return found;
}
