/**
 * A minimal but FAITHFUL `XMLHttpRequest` stub for the video upload paths.
 *
 * Why it is shared rather than inlined per test file: the uploader
 * (`lib/upload/video-upload.ts`) uses XHR rather than `fetch` because `fetch`
 * still cannot report request-body progress, and it depends on four parts of
 * the XHR surface — `upload.addEventListener("progress")`, the `load`/`error`/
 * `abort` events, `getResponseHeader("ETag")`, and `abort()`. A stub missing
 * any one of them fails with a confusing `TypeError` deep inside the uploader
 * instead of a useful assertion, so there is exactly one stub and every test
 * gets the whole surface.
 *
 * `vi.stubGlobal("fetch", …)` does NOT intercept these requests — the upload
 * PUT is an XHR, so any component test that reaches an upload must stub
 * `XMLHttpRequest` too or jsdom will attempt a real network call.
 */

export type FakeXHROptions = {
  /** Status the request resolves with. Non-2xx makes the uploader throw. */
  status?: number;
  /** ETag returned for the part/object, or null to emulate a bucket whose
   *  CORS config does not expose it (the complete route then uses ListParts). */
  etag?: string | null;
  /** Emit an `error` event instead of `load`. */
  fail?: boolean;
};

export function createFakeXHR(options: FakeXHROptions = {}) {
  const { status = 200, etag = '"fake-etag"', fail = false } = options;

  class FakeXHR {
    static last: FakeXHR | null = null;
    static instances: FakeXHR[] = [];

    status = status;
    method: string | null = null;
    url: string | null = null;
    headers: Record<string, string> = {};
    body: unknown = null;
    aborted = false;

    upload = {
      addEventListener: (type: string, cb: (e: ProgressEvent) => void) => {
        if (type === "progress") this._onProgress = cb;
      },
      removeEventListener: () => {},
    };

    private _onLoad: (() => void) | null = null;
    private _onError: (() => void) | null = null;
    private _onAbort: (() => void) | null = null;
    private _onProgress: ((e: ProgressEvent) => void) | null = null;

    constructor() {
      FakeXHR.last = this;
      FakeXHR.instances.push(this);
    }

    addEventListener(type: string, cb: () => void) {
      if (type === "load") this._onLoad = cb;
      if (type === "error") this._onError = cb;
      if (type === "abort") this._onAbort = cb;
    }
    removeEventListener() {}

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }

    /** The real XHR returns null for a header the response does not carry. */
    getResponseHeader(name: string): string | null {
      return name.toLowerCase() === "etag" ? etag : null;
    }

    send(body?: unknown) {
      this.body = body;
      const total = (body as { size?: number })?.size ?? 100;
      this._onProgress?.({
        lengthComputable: true,
        loaded: total,
        total,
      } as ProgressEvent);
      queueMicrotask(() => {
        if (this.aborted) return;
        if (fail) this._onError?.();
        else this._onLoad?.();
      });
    }

    abort() {
      this.aborted = true;
      this._onAbort?.();
    }
  }

  return FakeXHR;
}

/** The common case: every upload succeeds. */
export const FakeXHRSuccess = createFakeXHR();
