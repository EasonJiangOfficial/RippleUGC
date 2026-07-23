/**
 * A deterministic fake Wise HTTP server (WISE-DESIGN-SPEC.md §7.9, fixture #1).
 *
 * Implements exactly the endpoints `lib/payout/wise-client.ts`,
 * `lib/payout/wise-payouts.ts`, and `lib/payout/wise-webhook.ts` call — verified
 * by reading those files, not guessed from Wise's public docs:
 *
 *   GET  /v2/profiles
 *   GET  /v4/profiles/:profileId/balances?types=STANDARD
 *   POST /v1/accounts                                          (create recipient)
 *   POST /v3/profiles/:profileId/quotes
 *   POST /v1/transfers
 *   POST /v3/profiles/:profileId/transfers/:transferId/payments (fund)
 *   GET  /v1/transfers/:transferId                              (status poll)
 *   GET  /public-keys/notifications/live
 *   GET  /public-keys/notifications/sandbox
 *
 * Every scenario is scripted (no randomness, no wall-clock dependence beyond
 * `Date.now()` echoed back verbatim) so a test run is byte-for-byte repeatable.
 *
 * ─── Why this exists as a *fetch-redirect* fixture, not a real base-URL swap ──
 *
 * `getWiseBaseUrl` (wise-client.ts) and the mirrored constant in
 * wise-payouts.ts hardcode `https://api.sandbox.transferwise.tech` /
 * `https://api.wise.com`; `wise-webhook.ts` hardcodes
 * `https://wise.com/public-keys/notifications/{live,sandbox}`. None of the
 * three read an env-var override — there is no seam to "point" the app's
 * outbound Wise calls at a fixture by configuration alone. Adding one is an
 * app/lib change, which is out of scope for this executor brief (files under
 * e2e/ + e2e fixtures ONLY).
 *
 * The zero-app-change way to still make "point WISE base URLs at a fake
 * server" literally true is a process-level `fetch` redirect loaded via
 * `--require` BEFORE the Next.js server process starts — see
 * `wise-fetch-intercept.cjs` next to this file for that half, and its header
 * comment for the exact `NODE_OPTIONS` invocation. That module reads this
 * server's port from `E2E_FAKE_WISE_PORT` and rewrites matching hostnames to
 * `http://127.0.0.1:<port>` while preserving path/method/headers/body, so
 * every endpoint below is reached at the SAME path Wise itself would receive
 * (only the scheme+host change) — hostname routing is not needed inside this
 * server.
 *
 * ─── Two ways to drive it ──────────────────────────────────────────────────
 *
 * 1. In-process (same Node process as the caller): use the instance methods
 *    directly — `server.setProfiles(...)`, `server.scriptNextFunding(...)`,
 *    etc. This is what `e2e/wise-fake-server.spec.ts` (self-test, runs today,
 *    no browser/app needed) does.
 * 2. Cross-process (a real Next.js dev server, started separately, with
 *    `wise-fetch-intercept.cjs` preloaded): the SAME instance methods work if
 *    you hold a reference to the server object AND the interceptor points at
 *    ITS port — the control plane is just normal method calls, not HTTP,
 *    because the dev server never talks back to the test process except via
 *    the redirected Wise calls themselves. Configure state via the instance
 *    methods before triggering the UI action that provokes the call.
 */
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import crypto from "node:crypto";
import { AddressInfo } from "node:net";

// ─── Types mirroring the app's Wise wire shapes (see lib/payout/wise-client.ts,
// lib/payout/wise-payouts.ts) ────────────────────────────────────────────────

export interface FakeWiseProfile {
  id: number;
  type: "BUSINESS" | "PERSONAL";
  details: {
    businessName?: string;
    name?: string;
    firstName?: string;
    lastName?: string;
  };
}

export interface FakeWiseBalance {
  currency: string;
  amount: { value: number; currency: string };
}

/** Mirrors `WiseFundingOutcome` in lib/payout/wise-payouts.ts. */
export type FakeFundingOutcome = "COMPLETED" | "REJECTED" | "AMBIGUOUS";

interface ScriptedFunding {
  outcome: FakeFundingOutcome;
  errorCode?: string;
}

interface RequestLogEntry {
  method: string;
  path: string;
  at: number;
}

let recipientSeq = 5_000_000;
let transferSeq = 9_000_000;

export class FakeWiseServer {
  private readonly server: http.Server;
  private started = false;

  /** token -> profiles visible to that token (mirrors GET /v2/profiles auth). */
  private readonly profilesByToken = new Map<string, FakeWiseProfile[]>();
  /** profileId -> STANDARD USD-style balances. */
  private readonly balancesByProfile = new Map<number, FakeWiseBalance[]>();
  /** customerTransactionId -> transferId, for the real Wise create-transfer
   *  idempotency contract `wise-payouts.ts` relies on (retries must not double-send). */
  private readonly transferIdByCustomerTxnId = new Map<string, number>();
  /** transferId -> status string surfaced by GET /v1/transfers/:id. */
  private readonly transferStatus = new Map<number, string>();
  /** FIFO queue of scripted fund() outcomes; falls back to `defaultFunding`. */
  private fundingQueue: ScriptedFunding[] = [];
  private defaultFunding: ScriptedFunding = { outcome: "COMPLETED" };
  private readonly requestLog: RequestLogEntry[] = [];

  /** RSA keypair standing in for Wise's real webhook-signing key (test-only). */
  readonly webhookKeyPair: { publicKeyPem: string; privateKey: crypto.KeyObject };

  constructor() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    this.webhookKeyPair = {
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      privateKey,
    };
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        // A fixture bug should be loud, not a silently-hung request.
        // eslint-disable-next-line no-console
        console.error("[wise-fake-server] handler error", err);
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
        }
        res.end(JSON.stringify({ message: "wise-fake-server internal error" }));
      });
    });
  }

  get url(): string {
    if (!this.started) throw new Error("FakeWiseServer not started yet");
    const addr = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  get port(): number {
    if (!this.started) throw new Error("FakeWiseServer not started yet");
    return (this.server.address() as AddressInfo).port;
  }

  async listen(port = 0): Promise<this> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, "127.0.0.1", () => {
        this.server.removeListener("error", reject);
        resolve();
      });
    });
    this.started = true;
    return this;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
    this.started = false;
  }

  // ─── Scenario scripting ────────────────────────────────────────────────

  /** Sets the profile list a given bearer token resolves to. */
  setProfiles(token: string, profiles: FakeWiseProfile[]): void {
    this.profilesByToken.set(token, profiles);
  }

  /** Sets the STANDARD balances a given profileId reports. */
  setBalances(profileId: number, balances: FakeWiseBalance[]): void {
    this.balancesByProfile.set(profileId, balances);
  }

  /**
   * Queues the outcome the NEXT fund() call returns (FIFO). Unconsumed calls
   * fall back to `setDefaultFunding` (default: COMPLETED) so a test that
   * doesn't care about funding still gets a deterministic happy path.
   */
  scriptNextFunding(outcome: FakeFundingOutcome, errorCode?: string): void {
    this.fundingQueue.push({ outcome, errorCode });
  }

  setDefaultFunding(outcome: FakeFundingOutcome, errorCode?: string): void {
    this.defaultFunding = { outcome, errorCode };
  }

  /** Overrides the status GET /v1/transfers/:id reports for a given transfer. */
  setTransferStatus(transferId: number, status: string): void {
    this.transferStatus.set(transferId, status);
  }

  /** Clears every scripted scenario and the request log — a clean slate between tests. */
  reset(): void {
    this.profilesByToken.clear();
    this.balancesByProfile.clear();
    this.transferIdByCustomerTxnId.clear();
    this.transferStatus.clear();
    this.fundingQueue = [];
    this.defaultFunding = { outcome: "COMPLETED" };
    this.requestLog.length = 0;
  }

  getRequestLog(): readonly RequestLogEntry[] {
    return this.requestLog;
  }

  countRequests(pathSuffix: string): number {
    return this.requestLog.filter((r) => r.path.endsWith(pathSuffix)).length;
  }

  /**
   * Signs `rawBody` with the fixture's private key, RSA-SHA256 + base64 — the
   * exact scheme `verifyWiseSignature` (lib/payout/wise-webhook.ts) checks
   * against the public key this server serves at
   * /public-keys/notifications/{live,sandbox}. Use this to build a
   * `X-Signature-SHA256` header for a webhook POST test.
   */
  signWebhookPayload(rawBody: string): string {
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(rawBody);
    signer.end();
    return signer.sign(this.webhookKeyPair.privateKey, "base64");
  }

  // ─── HTTP dispatch ──────────────────────────────────────────────────────

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const fullUrl = new URL(req.url ?? "/", "http://internal");
    const path = fullUrl.pathname;
    this.requestLog.push({ method, path, at: Date.now() });

    const bearer = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");

    if (method === "GET" && path === "/v2/profiles") {
      return this.respondJson(res, 200, this.profilesByToken.get(bearer) ?? []);
    }

    const balancesMatch = path.match(/^\/v4\/profiles\/(\d+)\/balances$/);
    if (method === "GET" && balancesMatch) {
      const profileId = Number(balancesMatch[1]);
      return this.respondJson(res, 200, this.balancesByProfile.get(profileId) ?? []);
    }

    if (method === "POST" && path === "/v1/accounts") {
      return this.respondJson(res, 200, { id: recipientSeq++ });
    }

    const quoteMatch = path.match(/^\/v3\/profiles\/(\d+)\/quotes$/);
    if (method === "POST" && quoteMatch) {
      return this.respondJson(res, 200, {
        id: crypto.randomUUID(),
        paymentOptions: [
          { payIn: "BALANCE", payOut: "BALANCE", disabled: false, fee: { total: 0 } },
        ],
      });
    }

    if (method === "POST" && path === "/v1/transfers") {
      const body = await this.readJsonBody(req);
      const customerTransactionId =
        typeof body?.customerTransactionId === "string"
          ? body.customerTransactionId
          : undefined;
      if (customerTransactionId) {
        // Real Wise dedups by customerTransactionId — a retry must return the
        // SAME transfer id, never create a second one (wise-payouts.ts's
        // "duplicate txn-id recovery" contract).
        const existing = this.transferIdByCustomerTxnId.get(customerTransactionId);
        if (existing !== undefined) {
          return this.respondJson(res, 200, {
            id: existing,
            status: this.transferStatus.get(existing) ?? "incoming_payment_waiting",
            customerTransactionId,
          });
        }
      }
      const id = transferSeq++;
      if (customerTransactionId) {
        this.transferIdByCustomerTxnId.set(customerTransactionId, id);
      }
      this.transferStatus.set(id, "incoming_payment_waiting");
      return this.respondJson(res, 200, {
        id,
        status: "incoming_payment_waiting",
        customerTransactionId,
      });
    }

    const fundMatch = path.match(/^\/v3\/profiles\/(\d+)\/transfers\/(\d+)\/payments$/);
    if (method === "POST" && fundMatch) {
      const transferId = Number(fundMatch[2]);
      const script = this.fundingQueue.shift() ?? this.defaultFunding;
      if (script.outcome === "COMPLETED") {
        this.transferStatus.set(transferId, "outgoing_payment_sent");
        return this.respondJson(res, 200, { type: "BALANCE", status: "COMPLETED" });
      }
      if (script.outcome === "REJECTED") {
        this.transferStatus.set(transferId, "funds_refunded");
        return this.respondJson(res, 200, {
          type: "BALANCE",
          status: "REJECTED",
          errorCode: script.errorCode ?? "transfer.insufficient_funds",
        });
      }
      // AMBIGUOUS: a non-2xx with NO business `status` field is exactly what
      // `fundTransfer` (wise-payouts.ts) classifies as indeterminate — it must
      // NOT be guessed FAILED. Status stays whatever it was (unknown to us too).
      return this.respondJson(res, 500, { message: "temporarily unavailable" });
    }

    const transferStatusMatch = path.match(/^\/v1\/transfers\/(\d+)$/);
    if (method === "GET" && transferStatusMatch) {
      const transferId = Number(transferStatusMatch[1]);
      const status = this.transferStatus.get(transferId);
      if (status === undefined) {
        return this.respondJson(res, 404, { message: "transfer not found" });
      }
      return this.respondJson(res, 200, { id: transferId, status });
    }

    if (method === "GET" && /^\/public-keys\/notifications\/(live|sandbox)$/.test(path)) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(this.webhookKeyPair.publicKeyPem);
      return;
    }

    // ─── Control plane (fixture-only, not a real Wise endpoint) ───────────
    if (path === "/__control/health") {
      return this.respondJson(res, 200, { ok: true });
    }
    if (method === "POST" && path === "/__control/reset") {
      this.reset();
      return this.respondJson(res, 200, { ok: true });
    }
    if (method === "GET" && path === "/__control/log") {
      return this.respondJson(res, 200, this.requestLog);
    }
    if (method === "POST" && path === "/__control/profiles") {
      const body = await this.readJsonBody(req);
      if (typeof body?.token === "string" && Array.isArray(body?.profiles)) {
        this.setProfiles(body.token, body.profiles as FakeWiseProfile[]);
        return this.respondJson(res, 200, { ok: true });
      }
      return this.respondJson(res, 400, { message: "token + profiles required" });
    }
    if (method === "POST" && path === "/__control/balances") {
      const body = await this.readJsonBody(req);
      if (typeof body?.profileId === "number" && Array.isArray(body?.balances)) {
        this.setBalances(body.profileId, body.balances as FakeWiseBalance[]);
        return this.respondJson(res, 200, { ok: true });
      }
      return this.respondJson(res, 400, { message: "profileId + balances required" });
    }
    if (method === "POST" && path === "/__control/script-funding") {
      const body = await this.readJsonBody(req);
      if (typeof body?.outcome === "string") {
        this.scriptNextFunding(
          body.outcome as FakeFundingOutcome,
          typeof body?.errorCode === "string" ? body.errorCode : undefined,
        );
        return this.respondJson(res, 200, { ok: true });
      }
      return this.respondJson(res, 400, { message: "outcome required" });
    }

    return this.respondJson(res, 404, { message: `no fake route for ${method} ${path}` });
  }

  private respondJson(res: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(text);
  }

  private async readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    if (chunks.length === 0) return null;
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return null;
    }
  }
}

/** Convenience factory: create + start in one call. */
export async function startFakeWiseServer(port = 0): Promise<FakeWiseServer> {
  const server = new FakeWiseServer();
  await server.listen(port);
  return server;
}

// ─── Scenario builders ───────────────────────────────────────────────────
// Small helpers for the profile shapes the spec's journey list needs
// (multi-BUSINESS, PERSONAL-only) so callers don't hand-roll them.

export function businessProfile(id: number, businessName: string): FakeWiseProfile {
  return { id, type: "BUSINESS", details: { businessName } };
}

export function personalProfile(
  id: number,
  firstName: string,
  lastName: string,
): FakeWiseProfile {
  return { id, type: "PERSONAL", details: { firstName, lastName } };
}

export function usdBalance(valueDollars: number): FakeWiseBalance {
  return { currency: "USD", amount: { value: valueDollars, currency: "USD" } };
}
