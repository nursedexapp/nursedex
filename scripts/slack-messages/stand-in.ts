import { STATUS_CODES } from "node:http";
import { Socket } from "node:net";

export type Payload = Record<string, unknown>;

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface Answer {
  method?: string;
  url: string;
  reply?: Reply;
  replies?: Reply[];
  fails?: string;
}

export interface Outside {
  fetch: typeof fetch;
  posted: Payload[];
  refused: string[];
}

const SLACK = "https://slack.com/api/";
const SENDS_A_MESSAGE = new Set(["chat.postMessage", "chat.update"]);
const SENDS_NONE: Record<string, Payload> = {
  "chat.delete": {},
  "chat.getPermalink": {
    permalink:
      "https://nursedex.slack.com/archives/C0EXAMPLE/p1792000000000100",
  },
};
const MESSAGE_TIME = "1792000000.000100";
const LONGEST_RETRY_WAIT_MS = 30_000;

export function standInFetch(answers: Answer[]): Outside {
  const posted: Payload[] = [];
  const refused: string[] = [];
  const asked = new Map<Answer, number>();

  const refuse = (what: string): never => {
    refused.push(what);
    throw new Error(
      `The print of Slack messages has no made up answer for ${what}`,
    );
  };

  const answer = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = new Request(input, init);
    const { url, method } = request;

    if (url.startsWith(SLACK)) {
      const called = url.slice(SLACK.length);
      if (SENDS_A_MESSAGE.has(called)) {
        posted.push((await request.json()) as Payload);
        return Response.json({ ok: true, ts: MESSAGE_TIME });
      }
      const reply = SENDS_NONE[called] ?? refuse(`${method} ${url}`);
      return Response.json({ ok: true, ...reply });
    }

    const found = answers.find(
      (one) =>
        url.startsWith(one.url) && (one.method ?? method) === request.method,
    );
    if (!found) return refuse(`${method} ${url}`);
    if (found.fails) throw new TypeError(found.fails);
    const turn = asked.get(found) ?? 0;
    asked.set(found, turn + 1);
    const replies = found.replies ?? [found.reply ?? {}];
    if (replies.length === 0) return refuse(`${method} ${url}`);
    const {
      status = 200,
      headers,
      body,
    } = replies[Math.min(turn, replies.length - 1)];
    return new Response(
      body === undefined || status === 204
        ? null
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
      {
        status,
        statusText: STATUS_CODES[status],
        headers: { "content-type": "application/json", ...headers },
      },
    );
  };

  return { fetch: answer as typeof fetch, posted, refused };
}

export function refuseConnections(): () => void {
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...given: unknown[]) {
    const first = Array.isArray(given[0]) ? given[0][0] : given[0];
    const path =
      typeof first === "string"
        ? Number.isNaN(Number(first))
        : Boolean((first as { path?: string } | undefined)?.path);
    if (path) return Reflect.apply(connect, this, given) as Socket;
    process.nextTick(() =>
      this.destroy(
        new Error("The print of Slack messages makes no real connection"),
      ),
    );
    return this;
  } as typeof connect;
  return () => {
    Socket.prototype.connect = connect;
  };
}

export function holdClock(at: string): void {
  const held = Date.parse(at);
  const RealDate = Date;
  class HeldDate extends RealDate {
    constructor(...given: unknown[]) {
      super(...((given.length === 0 ? [held] : given) as [number]));
    }
    static now(): number {
      return held;
    }
  }
  globalThis.Date = HeldDate as DateConstructor;
}

export function skipRetryWaits(): void {
  const wait = globalThis.setTimeout;
  globalThis.setTimeout = ((
    run: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) =>
    wait(
      run,
      ms !== undefined && ms <= LONGEST_RETRY_WAIT_MS ? 0 : ms,
      ...args,
    )) as typeof setTimeout;
}

export function standInForOutside(at: string): void {
  refuseConnections();
  holdClock(at);
  skipRetryWaits();
}
