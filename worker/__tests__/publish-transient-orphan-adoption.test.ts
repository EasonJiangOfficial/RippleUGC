/**
 * Finding #4 (MED) + Finding #3b regression for the worker single-publish
 * per-target catch (worker/index.ts).
 *
 * The worker module constructs BullMQ Workers and runs startup IIFEs on import,
 * so — following the worker-hardening-fixes.test.ts / worker-guards.test.ts
 * convention — we mirror the catch block's transient-failure decision sequence
 * in an isolated pure function driven by injected spies, and assert the exact
 * side effects. The mirror MUST stay in lockstep with the real branch.
 *
 * What we pin:
 *  - ORPHAN ADOPTION (Finding #4): before scheduling a transient retry, the
 *    worker looks the post up by `post-target-<id>`. If PFM already holds one
 *    (the create's HTTP response was lost, so providerPostId was never
 *    recorded), it ADOPTS it and leaves the target PUBLISHING — it must NOT
 *    write FAILED and must NOT schedule a retry (which would double-post).
 *  - No orphan → FAILED + schedule transient retry (unchanged behavior).
 *  - EXHAUSTION (Finding #3b): when the budget is spent, the shared give-up
 *    handler fires exactly once for the target.
 *  - A non-transient error never triggers an orphan lookup or a retry.
 */
import { describe, it, expect, vi } from "vitest";

interface TargetRow {
  id: string;
  status: string;
  providerPostId: string | null;
}

interface Deps {
  isTransientPublishError: (err: unknown) => boolean;
  isTikTokRateCapError: (s: string) => boolean;
  findExistingPfmPostByExternalId: (externalId: string) => Promise<string | null>;
  scheduleTransientRetryIfEligible: (
    id: string,
  ) => Promise<{ scheduled: boolean; nextAt: Date | null; exhausted: boolean }>;
  notifyTransientRetryExhausted: (p: {
    userId: string;
    postId: string;
    targetId: string;
    label: string;
  }) => Promise<void>;
  updateTarget: (id: string, data: Partial<TargetRow>) => Promise<void>;
  log: (level: "INFO" | "WARN" | "ERROR", message: string) => Promise<void>;
}

/**
 * Faithful mirror of the worker/index.ts per-target catch transient path. Keep
 * this identical to the real branch — it is the unit under test.
 */
async function handlePublishFailure(
  deps: Deps,
  ctx: {
    err: unknown;
    target: TargetRow;
    label: string;
    message: string;
    apiResponse: string;
    savedProviderPostId: string | undefined;
    userId: string;
    scheduledPostId: string;
  },
): Promise<"adopted-publishing" | "failed"> {
  const { err, target, label, message, apiResponse, savedProviderPostId } = ctx;

  const transient = deps.isTransientPublishError(err);

  if (transient && !savedProviderPostId) {
    const orphan = await deps
      .findExistingPfmPostByExternalId(`post-target-${target.id}`)
      .catch(() => null);
    if (orphan) {
      await deps.updateTarget(target.id, { providerPostId: orphan });
      await deps.log("WARN", `${label}: post exists upstream | ${orphan}`);
      return "adopted-publishing";
    }
  }

  await deps.updateTarget(target.id, { status: "FAILED" });
  await deps.log("ERROR", `Failed ${label}: ${message} | API: ${apiResponse}`);

  if (deps.isTikTokRateCapError(`${message} ${apiResponse}`)) {
    await deps.scheduleTransientRetryIfEligible(target.id); // (cap path stub)
  } else if (transient) {
    const sched = await deps
      .scheduleTransientRetryIfEligible(target.id)
      .catch(() => null);
    if (sched?.scheduled && sched.nextAt) {
      await deps.log("INFO", `retry ${label} automatically`);
    } else if (sched?.exhausted) {
      await deps.notifyTransientRetryExhausted({
        userId: ctx.userId,
        postId: ctx.scheduledPostId,
        targetId: target.id,
        label,
      });
    }
  }

  return "failed";
}

function axiosError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), {
    isAxiosError: true,
    name: "AxiosError",
    response: { status, headers: {}, data: {} },
    toJSON: () => ({}),
  });
}

function makeDeps(overrides: Partial<Deps> = {}): { deps: Deps; spies: any } {
  const target: TargetRow = { id: "pt_1", status: "PUBLISHING", providerPostId: null };
  const spies = {
    findExistingPfmPostByExternalId: vi.fn(async () => null as string | null),
    scheduleTransientRetryIfEligible: vi.fn(async () => ({
      scheduled: true,
      nextAt: new Date(Date.now() + 10 * 60 * 1000),
      exhausted: false,
    })),
    notifyTransientRetryExhausted: vi.fn(async () => {}),
    updateTarget: vi.fn(async (_id: string, data: Partial<TargetRow>) => {
      Object.assign(target, data);
    }),
    log: vi.fn(async () => {}),
    target,
  };
  const deps: Deps = {
    // Real classifiers would be imported; here we inject faithful stand-ins so
    // the test drives the transient/permanent branch explicitly.
    isTransientPublishError: (err) =>
      typeof err === "object" &&
      err !== null &&
      "response" in err &&
      [429, 500, 502, 503].includes(
        (err as { response?: { status?: number } }).response?.status ?? 0,
      ),
    isTikTokRateCapError: () => false,
    findExistingPfmPostByExternalId: spies.findExistingPfmPostByExternalId,
    scheduleTransientRetryIfEligible: spies.scheduleTransientRetryIfEligible,
    notifyTransientRetryExhausted: spies.notifyTransientRetryExhausted,
    updateTarget: spies.updateTarget,
    log: spies.log,
    ...overrides,
  };
  return { deps, spies };
}

const baseCtx = {
  label: "INSTAGRAM @alice",
  message: "HTTP 502",
  apiResponse: "{}",
  savedProviderPostId: undefined,
  userId: "user-1",
  scheduledPostId: "sp_1",
};

describe("worker transient catch — orphan adoption (Finding #4)", () => {
  it("ADOPTS an orphaned PFM post and leaves the target PUBLISHING — no FAILED write, no retry", async () => {
    const { deps, spies } = makeDeps();
    spies.findExistingPfmPostByExternalId.mockResolvedValueOnce("pfm_orphan_1");

    const outcome = await handlePublishFailure(deps, {
      ...baseCtx,
      err: axiosError(502),
      target: spies.target,
    });

    expect(outcome).toBe("adopted-publishing");
    expect(spies.findExistingPfmPostByExternalId).toHaveBeenCalledWith(
      "post-target-pt_1",
    );
    // The FAILED write is PREVENTED; the target stays PUBLISHING with the
    // adopted providerPostId for the reconciliation cron to settle.
    expect(spies.target.status).toBe("PUBLISHING");
    expect(spies.target.providerPostId).toBe("pfm_orphan_1");
    expect(spies.updateTarget).toHaveBeenCalledTimes(1);
    expect(spies.updateTarget).toHaveBeenCalledWith("pt_1", {
      providerPostId: "pfm_orphan_1",
    });
    // A retry would double-post the already-live video — it must NOT schedule.
    expect(spies.scheduleTransientRetryIfEligible).not.toHaveBeenCalled();
    expect(spies.notifyTransientRetryExhausted).not.toHaveBeenCalled();
  });

  it("no orphan → marks FAILED and schedules a bounded transient retry", async () => {
    const { deps, spies } = makeDeps();
    spies.findExistingPfmPostByExternalId.mockResolvedValueOnce(null);

    const outcome = await handlePublishFailure(deps, {
      ...baseCtx,
      err: axiosError(502),
      target: spies.target,
    });

    expect(outcome).toBe("failed");
    expect(spies.findExistingPfmPostByExternalId).toHaveBeenCalledWith(
      "post-target-pt_1",
    );
    expect(spies.target.status).toBe("FAILED");
    expect(spies.scheduleTransientRetryIfEligible).toHaveBeenCalledWith("pt_1");
    expect(spies.notifyTransientRetryExhausted).not.toHaveBeenCalled();
  });

  it("does NOT look up an orphan when the create already returned a providerPostId", async () => {
    const { deps, spies } = makeDeps();

    await handlePublishFailure(deps, {
      ...baseCtx,
      err: axiosError(502),
      target: spies.target,
      savedProviderPostId: "pfm_from_callback",
    });

    // savedProviderPostId set means the accepted-upstream case was already
    // handled by shouldLeavePublishing upstream — the guard must be skipped.
    expect(spies.findExistingPfmPostByExternalId).not.toHaveBeenCalled();
    expect(spies.target.status).toBe("FAILED");
  });

  it("a PERMANENT (non-transient) error never triggers an orphan lookup or a retry", async () => {
    const { deps, spies } = makeDeps();

    const outcome = await handlePublishFailure(deps, {
      ...baseCtx,
      err: axiosError(400),
      target: spies.target,
      message: "HTTP 400",
    });

    expect(outcome).toBe("failed");
    expect(spies.findExistingPfmPostByExternalId).not.toHaveBeenCalled();
    expect(spies.scheduleTransientRetryIfEligible).not.toHaveBeenCalled();
    expect(spies.target.status).toBe("FAILED");
  });

  it("a lookup hiccup falls through to FAILED + retry (best-effort, never crashes the loop)", async () => {
    const { deps, spies } = makeDeps();
    spies.findExistingPfmPostByExternalId.mockRejectedValueOnce(
      new Error("PFM list endpoint down"),
    );

    const outcome = await handlePublishFailure(deps, {
      ...baseCtx,
      err: axiosError(503),
      target: spies.target,
    });

    expect(outcome).toBe("failed");
    expect(spies.target.status).toBe("FAILED");
    expect(spies.scheduleTransientRetryIfEligible).toHaveBeenCalledWith("pt_1");
  });
});

describe("worker transient catch — exhaustion give-up (Finding #3b)", () => {
  it("fires the shared give-up handler exactly once when the budget is exhausted", async () => {
    const { deps, spies } = makeDeps();
    spies.findExistingPfmPostByExternalId.mockResolvedValueOnce(null);
    spies.scheduleTransientRetryIfEligible.mockResolvedValueOnce({
      scheduled: false,
      nextAt: null,
      exhausted: true,
    });

    await handlePublishFailure(deps, {
      ...baseCtx,
      err: axiosError(503),
      target: spies.target,
    });

    expect(spies.target.status).toBe("FAILED");
    expect(spies.notifyTransientRetryExhausted).toHaveBeenCalledTimes(1);
    expect(spies.notifyTransientRetryExhausted).toHaveBeenCalledWith({
      userId: "user-1",
      postId: "sp_1",
      targetId: "pt_1",
      label: "INSTAGRAM @alice",
    });
    // No self-heal promise when nothing was scheduled.
    expect(spies.log).not.toHaveBeenCalledWith(
      "INFO",
      expect.stringContaining("automatically"),
    );
  });

  it("does NOT fire the give-up handler when the schedule succeeded", async () => {
    const { deps, spies } = makeDeps();
    spies.findExistingPfmPostByExternalId.mockResolvedValueOnce(null);

    await handlePublishFailure(deps, {
      ...baseCtx,
      err: axiosError(500),
      target: spies.target,
    });

    expect(spies.scheduleTransientRetryIfEligible).toHaveBeenCalledWith("pt_1");
    expect(spies.notifyTransientRetryExhausted).not.toHaveBeenCalled();
  });
});
