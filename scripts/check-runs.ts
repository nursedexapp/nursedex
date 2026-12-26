export type CheckRunsGet = <T>(path: string) => Promise<T>;

type CheckRunsPage<R> = { total_count?: number; check_runs?: R[] };

const PAGE_SIZE = 100;

const latestRunsPath = (repo: string, sha: string): string =>
  `/repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=${PAGE_SIZE}`;

export async function readCheckRunsNamed<R>(
  get: CheckRunsGet,
  repo: string,
  sha: string,
  names: string[],
): Promise<R[]> {
  const pages = await Promise.all(
    names.map((name) =>
      get<CheckRunsPage<R>>(
        `${latestRunsPath(repo, sha)}&check_name=${encodeURIComponent(name)}`,
      ),
    ),
  );
  return pages.flatMap((page) => page?.check_runs ?? []);
}

export async function readAllCheckRuns<R>(
  get: CheckRunsGet,
  repo: string,
  sha: string,
): Promise<R[]> {
  const all: R[] = [];
  for (let page = 1; ; page += 1) {
    const reply = await get<CheckRunsPage<R>>(
      `${latestRunsPath(repo, sha)}&page=${page}`,
    );
    const runs = reply?.check_runs ?? [];
    all.push(...runs);
    if (runs.length < PAGE_SIZE) return all;
  }
}
