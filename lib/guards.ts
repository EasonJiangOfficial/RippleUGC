/**
 * Runtime assertion guards for critical code paths.
 * Throw immediately with descriptive messages when invariants are violated.
 */

export class PreconditionError extends Error {
  constructor(message: string) {
    super(`Precondition failed: ${message}`);
    this.name = 'PreconditionError';
  }
}

export class PostconditionError extends Error {
  constructor(message: string) {
    super(`Postcondition failed: ${message}`);
    this.name = 'PostconditionError';
  }
}

export function precondition(condition: boolean, message: string): asserts condition {
  if (!condition) throw new PreconditionError(message);
}

export function postcondition(condition: boolean, message: string): asserts condition {
  if (!condition) throw new PostconditionError(message);
}

export function requireDefined<T>(value: T | null | undefined, name: string): T {
  if (value === null || value === undefined) {
    throw new PreconditionError(`${name} must not be null or undefined`);
  }
  return value;
}

export function requireFutureDate(date: Date, fieldName: string): void {
  precondition(
    date.getTime() > Date.now(),
    `${fieldName} must be in the future (got ${date.toISOString()}, now is ${new Date().toISOString()})`
  );
}

export function requireNonEmptyString(value: unknown, fieldName: string): string {
  precondition(
    typeof value === 'string' && value.trim().length > 0,
    `${fieldName} must be a non-empty string`
  );
  return value as string;
}
