/**
 * The planner's row-window contract, shared by `GET /api/posts` (which
 * enforces it) and the planner UI (which has to be able to SAY when it bit).
 *
 * Client-safe: pure values, no server imports.
 */

/**
 * Maximum rows `GET /api/posts` will return. Unchanged in value since the
 * route was written — what changed (2026-08-02) is WHICH rows it spends the
 * budget on: active creative phases are served first and terminal POSTED rows
 * only get what is left over, because the old single-query cap sorted every
 * finished row ahead of every untouched planner row and then cut from the
 * bottom.
 */
export const PLANNER_ROW_CAP = 500;

/**
 * Response header carrying the number of listable rows the window did NOT
 * return (`0` when nothing was dropped). A silent truncation is what turned a
 * capacity limit into a "my scheduled count is wrong" bug report; this makes
 * the next one self-diagnosing.
 */
export const PLANNER_HIDDEN_HEADER = "X-Ripple-Planner-Hidden";
