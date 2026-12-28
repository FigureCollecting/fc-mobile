// Checks that the browser test shards of build.yml and stack.yml run every test once (deploy/__tests__/e2eShards.test.ts).

/** Projects of playwright.config.ts that CI leaves out. A project neither here nor in the workflow's command fails the test. */
export const NOT_IN_CI: readonly string[] = ['mobile-chromium', 'webkit'];

/** The tests in the output of `playwright test --list`, one string each: project, file, line and title. */
export function listedTests(output: string): string[] {
  const tests = output.split('\n').filter((line) => /^\s+\[[^\]]+\] › /.test(line)).map((line) => line.trim());
  const total = /^Total: (\d+) tests? in /m.exec(output)?.[1];
  if (Number(total) !== tests.length) throw new Error(`read ${tests.length} tests from a list of ${total ?? 'no total'}`);
  return tests;
}

export const projectOf = (test: string): string => test.slice(1, test.indexOf(']'));

/** What is wrong with a split: tests of `expected` in no shard, in more than one, and tests of a shard not in `expected`. */
export function shardProblems(expected: readonly string[], shards: readonly (readonly string[])[]): string[] {
  const seen = new Map<string, number>();
  for (const test of shards.flat()) seen.set(test, (seen.get(test) ?? 0) + 1);
  const known = new Set(expected);
  return [
    ...expected.filter((test) => !seen.has(test)).map((test) => `in no shard: ${test}`),
    ...[...seen].filter(([, times]) => times > 1).map(([test, times]) => `${times} times: ${test}`),
    ...[...seen.keys()].filter((test) => !known.has(test)).map((test) => `not expected: ${test}`),
  ];
}
