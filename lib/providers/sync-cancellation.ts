export class SyncCancelledBeforeMetrics extends Error {
  constructor() { super("Account sync cancelled before metrics writes"); this.name = "SyncCancelledBeforeMetrics"; }
}

/** Used only in the preparation phase. Never race a database mutation. */
export function syncPreparation<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return read();
  if (signal.aborted) return Promise.reject(new SyncCancelledBeforeMetrics());
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new SyncCancelledBeforeMetrics());
    signal.addEventListener("abort", abort, { once: true });
    void Promise.resolve().then(() => { assertSyncNotCancelled(signal); return read(); }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function assertSyncNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new SyncCancelledBeforeMetrics();
}
