/** A failed feed drain has written no metrics yet. Carry its retry deadline
 * across the worker boundary without keeping an HTTP request asleep. */
export class PfmFeedRetryDeferred extends Error {
  constructor(readonly notBefore: number) {
    super("Post for Me feed refresh deferred until its retry window");
  }
}
