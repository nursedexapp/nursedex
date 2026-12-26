export type CheckRunsGet = <T>(path: string) => Promise<T>;

type CheckRunsPage<R> = { check_runs?: R[] };

const PAGE_SIZE = 100;

export async function readCheckRunsNamed<R>(
  get: CheckRunsGet,
  repo: string,
  sha: string,
  names: string[],
): Promise<R[]> {
  const perName = await Promise.all(
    names.map((name) =>
      readEveryPage<R>(
        get,
        `${latestRunsPath(repo, sha)}&check_name=${encodeURIComponent(name)}`,
      ),
    ),
  );
  return perName.flat();
}

export async function readAllCheckRuns<R>(
  get: CheckRunsGet,
  repo: string,
  sha: string,
): Promise<R[]> {
  return readEveryPage<R>(get, latestRunsPath(repo, sha));
}

function latestRunsPath(repo: string, sha: string): string {
  return `/repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=${PAGE_SIZE}`;
}

async function readEveryPage<R>(get: CheckRunsGet, path: string): Promise<R[]> {
  const all: R[] = [];
  for (let page = 1; ; page += 1) {
    const reply = await get<CheckRunsPage<R>>(`${path}&page=${page}`);
    if (!Array.isArray(reply?.check_runs)) {
      throw new Error(`GitHub's reply to ${path} has no check_runs list`);
    }
    all.push(...reply.check_runs);
    if (reply.check_runs.length < PAGE_SIZE) return all;
  }
}
