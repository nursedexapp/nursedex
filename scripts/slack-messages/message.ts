import type { Payload } from "./stand-in";

export interface Expected {
  key: string;
  kind: "alert" | "recovery" | "reminder" | "digest" | "request";
  urgent: boolean;
}

export interface Message extends Expected {
  payload: Payload;
}

export const alert = (key: string) => expected(key, "alert");
export const recovery = (key: string) => expected(key, "recovery");
export const reminder = (key: string) => expected(key, "reminder");
export const digest = (key: string) => expected(key, "digest");
export const request = (key: string) => expected(key, "request");

function expected(key: string, kind: Expected["kind"]): Expected {
  return { key, kind, urgent: false };
}

export function asJson(value: unknown): string {
  const plain = JSON.stringify(value, null, 2).replace(
    /[^\x00-\x7f]/g,
    (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `${plain}\n`;
}

export function keepWaiting(
  messages: Message[],
  last: { key: string; waiting?: boolean }[],
): (Message & { waiting?: true })[] {
  const waiting = new Set(
    last.filter((one) => one.waiting).map((one) => one.key),
  );
  return messages.map(({ payload, ...named }) => ({
    ...named,
    ...(waiting.has(named.key) ? { waiting: true as const } : {}),
    payload,
  }));
}

export function nameMessages(
  posts: Expected[],
  posted: Payload[],
  refused: string[],
  said: string,
): Message[] {
  const keys = posts.map((one) => one.key).join(", ");
  if (refused.length > 0) {
    throw new Error(
      `Printing ${keys} asked for something nothing was made up for: ${refused.join(", ")}`,
    );
  }
  if (posted.length !== posts.length) {
    throw new Error(
      `Printing ${keys} should post ${posts.length} and posted ${posted.length}.\n${JSON.stringify(posted, null, 2)}\n${said}`,
    );
  }
  return posts.map((one, at) => ({ ...one, payload: posted[at] }));
}
