import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { GET as dataDrift } from "@/app/api/cron/data-drift/route";
import { GET as sentryAlerts } from "@/app/api/cron/sentry-alerts/route";
import { POST as stripeWebhook } from "@/app/api/stripe/webhook/route";
import { withCronAlerting } from "@/lib/cron/alerting";
import { readReference } from "@/lib/data-drift/zips";
import { cronRequest, printScenario, table, type Scenario } from "./app";
import { inTime } from "./in-time";
import {
  DATABASE,
  DATABASE_ERROR,
  daysAgo,
  NOW,
  SECRET,
  words,
} from "./made-up";
import { alert, recovery, reminder, type Message } from "./message";
import { CRON_FOLDER, cronJobs } from "./repo-files";
import type { Answer } from "./stand-in";

const LONGEST_JOB = "publish-scheduled-posts";
const PRINTED_BY_SENTRY = "sentry-alerts";
const DATABASE_REFUSES = {
  status: 500,
  body: { message: DATABASE_ERROR, code: "57014" },
};

export function alertScenarios(): Scenario[] {
  return [
    ...cronFailures(),
    stripeFailure(),
    ...storedDataDrift(),
    ...sentry(),
  ];
}

function cronFailures(): Scenario[] {
  const request = () => cronRequest(LONGEST_JOB);
  return [
    {
      posts: [alert("cron-threw")],
      answers: [],
      run: () =>
        withCronAlerting(LONGEST_JOB, async () => {
          throw new Error(DATABASE_ERROR);
        })(request()),
    },
    {
      posts: [alert("cron-answered-an-error")],
      answers: [],
      run: () =>
        withCronAlerting(LONGEST_JOB, async () =>
          NextResponse.json({ error: "Internal error" }, { status: 500 }),
        )(request()),
    },
  ];
}

export async function everyCronJobSaysTheSame(
  root: string,
  printed: Message[],
  said: () => string,
): Promise<void> {
  const folder = join(root, CRON_FOLDER);
  const opening = (message: Message | undefined, job: string) =>
    String(message?.payload.text).split("\n")[0].replace(job, "");
  const usual = opening(
    printed.find((one) => one.key === "cron-threw"),
    LONGEST_JOB,
  );
  for (const job of cronJobs(root)) {
    if (job === PRINTED_BY_SENTRY) continue;
    if (printed.some((one) => one.key === `cron-threw-${job}`)) continue;
    const { GET } = (await import(join(folder, job, "route.ts"))) as {
      GET: (request: NextRequest) => Promise<Response>;
    };
    const [message] = await inTime(
      `Failing the ${job} job`,
      printScenario({
        posts: [alert(`cron-threw-${job}`)],
        answers: [{ url: DATABASE, reply: DATABASE_REFUSES }],
        run: () => GET(cronRequest(job)),
      }),
      { said },
    );
    if (opening(message, job) !== usual) {
      throw new Error(
        `The ${job} job words its failure in its own way, so print it as a message of its own in alerts.ts.`,
      );
    }
  }
}

function stripeFailure(): Scenario {
  const payload = JSON.stringify({
    id: "evt_1ExampleExampleExampleEx",
    object: "event",
    type: "customer.subscription.updated",
    created: Date.parse(NOW) / 1000,
    data: { object: { id: "sub_1ExampleExampleExampleEx" } },
  });
  return {
    posts: [alert("stripe-webhook-failed")],
    answers: [
      { url: table("subscriptions"), reply: DATABASE_REFUSES },
      { method: "GET", url: table("webhook_alert_log"), reply: { body: [] } },
      {
        method: "POST",
        url: table("webhook_alert_log"),
        reply: { status: 201 },
      },
    ],
    run: async () => {
      const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
        payload,
        secret: SECRET,
        timestamp: Date.parse(NOW) / 1000,
      });
      return stripeWebhook(
        new NextRequest("https://nursedex.com/api/stripe/webhook", {
          method: "POST",
          headers: { "stripe-signature": signature },
          body: payload,
        }),
      );
    },
  };
}

function storedDataDrift(): Scenario[] {
  const nurses = Array.from({ length: 134 }, (_, at) => ({
    user_id: `nurse-${at}`,
    profile_completeness: at < 60 ? at % 10 : at < 67 ? 100 : 10,
    photos: [],
    bio: null,
    skills: [],
    care_philosophy: null,
    availability_commitment: [],
    time_slots: [],
    rate_min: null,
    rate_max: null,
    has_transportation: false,
    covid_vaccinated: null,
    travel_radius_miles: null,
  }));
  const zips = [...readReference().values()].slice(0, 100).map((zip, at) => ({
    zip: zip.zip,
    latitude: zip.latitude + (at < 25 ? 0.4 + at / 100 : 0),
    longitude: zip.longitude,
  }));
  const whole = (rows: unknown[]) => ({
    headers: { "content-range": `0-${rows.length - 1}/${rows.length}` },
    body: rows,
  });
  const answers = (tally: Answer["reply"]): Answer[] => [
    { url: table("nurse_profiles"), reply: whole(nurses) },
    { url: table("zip_codes"), reply: whole(zips) },
    { url: table("consent_tally"), reply: tally },
    { url: table("job_heartbeats"), reply: { status: 201 } },
  ];
  const run = () => dataDrift(cronRequest("data-drift"));
  return [
    {
      posts: [alert("data-drift")],
      answers: answers({ body: [] }),
      run,
    },
    {
      posts: [
        alert("data-drift-tally-unreadable"),
        alert("cron-threw-data-drift"),
      ],
      answers: answers(DATABASE_REFUSES),
      run,
    },
  ];
}

function sentry(): Scenario[] {
  const issues = "https://sentry.io/api/0/projects/example/example/issues/";
  const lastSuccess = (minutes: number): Answer[] => [
    {
      method: "GET",
      url: table("job_heartbeats"),
      reply: { body: [{ last_success_at: daysAgo(minutes / (24 * 60)) }] },
    },
    { url: table("job_heartbeats"), reply: { status: 201 } },
    {
      method: "GET",
      url: table("sentry_issue_alert_log"),
      reply: { body: [] },
    },
    { url: table("sentry_issue_alert_log"), reply: { status: 201 } },
  ];
  const down: Answer = { url: issues, fails: "fetch failed" };
  const run = () => sentryAlerts(cronRequest("sentry-alerts"));
  return [
    {
      posts: [alert("sentry-down")],
      answers: [...lastSuccess(15), down],
      run,
    },
    {
      posts: [reminder("sentry-still-down")],
      answers: [...lastSuccess(122), down],
      run,
    },
    {
      posts: [alert("sentry-issue")],
      answers: [
        ...lastSuccess(15),
        {
          url: issues,
          reply: {
            body: [
              {
                id: "7012345678",
                shortId: "NURSEDEX-SITE-1ZZ",
                title: `TypeError: ${words(240)}`,
                culprit: words(200),
                level: "error",
                permalink:
                  "https://example.sentry.io/issues/7012345678/?project=4500000000000000",
              },
            ],
          },
        },
      ],
      run,
    },
    {
      posts: [recovery("sentry-back")],
      answers: [...lastSuccess(119), { url: issues, reply: { body: [] } }],
      run,
    },
  ];
}
