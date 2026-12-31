import { spawn } from "node:child_process";

const LIMIT_MS = 40_000;
const WHOLE_PRINT_SECONDS = 45;
const startedAt = process.uptime();
const wait = globalThis.setTimeout;
const stopWaiting = globalThis.clearTimeout;
const running = new Set<number>();
process.on("exit", () => running.forEach(stopWithAllItStarted));

function timeLeft(): number {
  const spent = process.uptime() - startedAt;
  const left = Math.round((WHOLE_PRINT_SECONDS - spent) * 1000);
  return Math.max(0, Math.min(LIMIT_MS, left));
}

export async function inTime<T>(
  what: string,
  work: Promise<T>,
  {
    limitMs = LIMIT_MS,
    said = () => "",
    stop = () => {},
  }: { limitMs?: number; said?: () => string; stop?: () => void } = {},
): Promise<T> {
  const left = limitMs === LIMIT_MS ? timeLeft() : limitMs;
  const why =
    left < limitMs
      ? `The whole print passed its limit of ${WHOLE_PRINT_SECONDS} seconds. It had reached: ${what}.`
      : `${what} was stopped after ${limitMs / 1000} seconds.`;
  let timer: ReturnType<typeof wait> | undefined;
  const late = new Promise<never>((_done, fail) => {
    timer = wait(() => {
      stop();
      const printed = said().trim();
      fail(
        new Error(
          `${why} It had printed${printed ? `:\n${printed}` : " nothing."}`,
        ),
      );
    }, left);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    stopWaiting(timer);
  }
}

export function runToEnd(
  what: string,
  command: string,
  {
    args,
    cwd,
    env,
    stdin = "",
    limitMs,
  }: {
    args: string[];
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    stdin?: string;
    limitMs?: number;
  },
): Promise<string> {
  const child = spawn(command, args, { cwd, env, detached: true });
  let said = "";
  child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (said += chunk.toString()));
  child.stdin.on("error", () => {});
  const { pid } = child;
  if (pid) running.add(pid);
  const ended = new Promise<string>((done, fail) => {
    child.on("error", fail);
    child.on("close", () => {
      if (pid) running.delete(pid);
      done(said);
    });
  });
  child.stdin.end(stdin);
  return inTime(what, ended, {
    limitMs,
    said: () => said,
    stop: () => {
      if (pid) stopWithAllItStarted(pid);
    },
  });
}

function stopWithAllItStarted(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (err: unknown) {
    const macRefusesWhatHasJustEnded = "EPERM";
    const { code } = err as NodeJS.ErrnoException;
    if (code !== "ESRCH" && code !== macRefusesWhatHasJustEnded) throw err;
  }
}
