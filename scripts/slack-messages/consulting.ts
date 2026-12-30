import { GET as invoice } from "@/app/api/cron/consulting-invoice/route";
import { POST as interact } from "@/app/api/slack/interactivity/route";
import { POST as setUp } from "@/app/api/slack/setup/route";
import { POST as track } from "@/app/api/slack/track/route";
import { OPS_CHANNEL_ID } from "@/lib/slack/constants";
import {
  APPROVE_ACTION,
  NEW_REQUEST_CALLBACK,
  REJECT_ACTION,
  TRIAGE_CALLBACK,
} from "@/lib/slack/views";
import {
  adminRequest,
  cronRequest,
  slackRequest,
  table,
  type Scenario,
} from "./app";
import { ASKED_BY, DECIDED_BY, REPOSITORY, words } from "./made-up";
import { alert, digest, request } from "./message";
import type { Answer, Payload, Reply } from "./stand-in";

const LONGEST_TITLE = 150;
const LONGEST_SECTION = 3000;
const REQUEST_ID = 1042;
const ISSUE = {
  number: 1455,
  html_url: `https://github.com/${REPOSITORY}/issues/1455`,
};
const GITHUB_ISSUES = `https://api.github.com/repos/${REPOSITORY}/issues`;
const GITHUB_REFUSES: Reply = {
  status: 502,
  body: { message: "Server Error" },
};
const CHANGED: Reply = { body: [{ id: REQUEST_ID }] };
const WRITTEN: Reply = { status: 204 };

const FORM = {
  title: words(LONGEST_TITLE),
  description: words(LONGEST_SECTION - "*Details*\n".length),
  urgency: "urgent",
  deadline: "2026-11-30",
  links: `https://example.com/screenshots/${"search-page-".repeat(12)}1.png https://example.com/screenshots/${"profile-page-".repeat(12)}2.png`,
};

export function consultingScenarios(): Scenario[] {
  return [
    {
      posts: [request("consulting-new-request-button")],
      answers: [],
      run: () => setUp(adminRequest("/api/slack/setup")),
    },
    newRequest(),
    ...triage(),
    ...decisions(),
    completion(),
    ...invoices(),
  ];
}

function row(status: string, more: Payload = {}): Reply {
  return {
    body: {
      id: REQUEST_ID,
      ...FORM,
      requested_by: ASKED_BY,
      status,
      type: "ad_hoc",
      rate: 75,
      estimate_hours: 137.5,
      slack_channel: OPS_CHANNEL_ID,
      slack_thread_ts: "1792000000.000100",
      ...more,
    },
  };
}

function requests(reads: Reply[], writes: Reply[]): Answer[] {
  const url = table("consulting_requests");
  return [
    { method: "GET", url, replies: reads },
    { method: "PATCH", url, replies: writes },
  ];
}

function newRequest(): Scenario {
  const values = {
    title: { value: { value: FORM.title } },
    description: { value: { value: FORM.description } },
    urgency: { value: { selected_option: { value: FORM.urgency } } },
    deadline: { value: { selected_date: FORM.deadline } },
    links: { value: { value: FORM.links } },
  };
  return {
    posts: [
      request("consulting-request-arriving"),
      request("consulting-request-awaiting-triage"),
      request("consulting-request-to-triage"),
    ],
    answers: [
      {
        method: "POST",
        url: table("consulting_requests"),
        reply: { status: 201, body: { id: REQUEST_ID } },
      },
      {
        method: "GET",
        url: table("consulting_requests"),
        reply: { body: [] },
      },
      { url: "https://api.anthropic.com/v1/messages", reply: { status: 529 } },
    ],
    run: () =>
      interact(
        slackRequest({
          type: "view_submission",
          user: { id: ASKED_BY },
          view: {
            id: "V0EXAMPLE",
            callback_id: NEW_REQUEST_CALLBACK,
            state: { values },
          },
        }),
      ),
  };
}

function triage(): Scenario[] {
  const submit = (type: string) => () =>
    interact(
      slackRequest({
        type: "view_submission",
        user: { id: DECIDED_BY },
        view: {
          id: "V0EXAMPLE",
          callback_id: TRIAGE_CALLBACK,
          private_metadata: String(REQUEST_ID),
          state: {
            values: {
              type: { value: { selected_option: { value: type } } },
              estimate: { value: { value: "137.5" } },
            },
          },
        },
      }),
    );
  const maintenance = { type: "maintenance", rate: 25 };
  return [
    {
      posts: [
        request("consulting-request-awaiting-approval"),
        request("consulting-triaged-ad-hoc"),
      ],
      answers: requests([row("triaged")], [WRITTEN]),
      run: submit("ad_hoc"),
    },
    {
      posts: [
        digest("consulting-request-cleared"),
        digest("consulting-triaged-maintenance"),
        digest("consulting-request-with-issue"),
        digest("consulting-issue-created"),
      ],
      answers: [
        ...requests(
          [
            row("approved", maintenance),
            row("approved", {
              ...maintenance,
              github_issue_number: ISSUE.number,
              github_issue_url: ISSUE.html_url,
            }),
          ],
          [WRITTEN, CHANGED, WRITTEN],
        ),
        { url: GITHUB_ISSUES, reply: { status: 201, body: ISSUE } },
      ],
      run: submit("maintenance"),
    },
  ];
}

function decisions(): Scenario[] {
  const press = (action_id: string) => () =>
    interact(
      slackRequest({
        type: "block_actions",
        user: { id: DECIDED_BY },
        actions: [{ action_id, value: String(REQUEST_ID) }],
      }),
    );
  const decided = { approved_by: DECIDED_BY };
  return [
    {
      posts: [
        digest("consulting-request-approved"),
        digest("consulting-approved"),
        alert("consulting-issue-not-created"),
      ],
      answers: [
        ...requests(
          [row("triaged"), row("approved", decided)],
          [CHANGED, CHANGED, WRITTEN],
        ),
        { url: GITHUB_ISSUES, reply: GITHUB_REFUSES },
      ],
      run: press(APPROVE_ACTION),
    },
    {
      posts: [
        digest("consulting-request-rejected"),
        digest("consulting-rejected"),
      ],
      answers: requests([row("triaged"), row("rejected", decided)], [CHANGED]),
      run: press(REJECT_ACTION),
    },
  ];
}

function completion(): Scenario {
  const issue = {
    approved_by: DECIDED_BY,
    github_issue_number: ISSUE.number,
    github_issue_url: ISSUE.html_url,
  };
  const prs = Array.from({ length: 24 }, (_, at) => ({
    url: `https://github.com/${REPOSITORY}/pull/${1401 + at}`,
    title: words(120 - at),
  }));
  return {
    posts: [
      digest("consulting-done"),
      digest("consulting-request-done"),
      alert("consulting-issue-not-closed"),
    ],
    answers: [
      ...requests([row("approved", issue), row("done", issue)], []),
      {
        url: table("rpc/complete_consulting_request"),
        reply: { body: JSON.stringify("completed") },
      },
      { url: GITHUB_ISSUES, reply: GITHUB_REFUSES },
    ],
    run: () =>
      track(
        adminRequest("/api/slack/track", {
          request_id: REQUEST_ID,
          billed_min: 8250,
          wall_clock_min: 12345,
          commit_span_min: 10987,
          summary: words(LONGEST_SECTION),
          changelog: words(LONGEST_SECTION - "*Changelog*\n".length),
          prs,
        }),
      ),
  };
}

function invoices(): Scenario[] {
  const entries = (rate: number | null) =>
    Array.from({ length: 12 }, (_, at) => ({
      billed_min: 8250 + at,
      request: {
        id: REQUEST_ID + at,
        title: words(LONGEST_TITLE - at),
        rate,
        type: "ad_hoc",
      },
    }));
  const run = () => invoice(cronRequest("consulting-invoice?month=2026-09"));
  const answers = (rate: number | null): Answer[] => [
    { url: table("consulting_time_entries"), reply: { body: entries(rate) } },
    { url: table("job_heartbeats"), reply: { status: 201 } },
  ];
  return [
    { posts: [digest("consulting-invoice")], answers: answers(75), run },
    {
      posts: [alert("consulting-invoice-without-a-rate")],
      answers: answers(null),
      run,
    },
  ];
}
