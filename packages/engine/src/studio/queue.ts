/**
 * One serial queue per project (R2, B12; the layout's caller contract): `collectGarbage`, `syncDerivedFiles`, dist
 * writes and `writeHead` never overlap one another. A failed job never poisons the jobs queued behind it.
 */
export interface ProjectQueue {
  run<T>(fn: () => Promise<T> | T): Promise<T>;
}

export function createProjectQueue(): ProjectQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run(fn) {
      const job = tail.then(fn);
      tail = job.catch(() => {});
      return job;
    },
  };
}
