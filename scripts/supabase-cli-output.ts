const SLACK_ERROR_LIMIT = 500;

export class SupabaseCliError extends Error {
  constructor(code: string, message: string) {
    super(`${code}: ${withoutPasswords(message)}`);
    this.name = "SupabaseCliError";
  }
}

export function throwIfCliError(raw: string): void {
  const reply = firstJson(raw);
  if (!isRecord(reply) || reply._tag !== "Error") return;
  const error = isRecord(reply.error) ? reply.error : {};
  throw new SupabaseCliError(
    typeof error.code === "string" ? error.code : "UnknownError",
    typeof error.message === "string"
      ? error.message
      : "the Supabase CLI gave no message",
  );
}

export function couldNotReadAlert({
  check,
  next,
  error,
  runUrl,
}: {
  check: string;
  next?: string;
  error: string;
  runUrl: string | undefined;
}): { title: string; report: string } {
  return {
    title: `*The ${check} could not read production's database*`,
    report: [
      next,
      `\`\`\`${forSlackBlock(error)}\`\`\``,
      runUrl && `<${runUrl}|View run>`,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

export function currentRunUrl(
  env: Record<string, string | undefined>,
): string | undefined {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = env;
  if (!GITHUB_SERVER_URL || !GITHUB_REPOSITORY || !GITHUB_RUN_ID) {
    return undefined;
  }
  return `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
}

function firstJson(raw: string): unknown {
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*[[{]/.test(lines[i])) continue;
    for (const candidate of [lines.slice(i).join("\n"), lines[i]]) {
      try {
        return JSON.parse(candidate);
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutPasswords(text: string): string {
  return text
    .replace(/(:\/\/[^\s:/@]+):\S+@/g, "$1:[removed]@")
    .replace(/(password=)(?:'[^']*'|"[^"]*"|\S+)/gi, "$1[removed]");
}

function forSlackBlock(error: string): string {
  const words = withoutPasswords(error)
    .replaceAll("```", "'''")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .split(/\s+/)
    .filter(Boolean);
  const whole = words.join(" ");
  if (whole.length <= SLACK_ERROR_LIMIT) return whole;

  let cut = "";
  for (const word of words) {
    const longer = cut ? `${cut} ${word}` : word;
    if (longer.length >= SLACK_ERROR_LIMIT) break;
    cut = longer;
  }
  return `${cut || whole.slice(0, SLACK_ERROR_LIMIT - 1)}…`;
}
