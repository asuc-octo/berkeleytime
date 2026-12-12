import { setTimeout as sleep } from "node:timers/promises";

import { PullerError, classifyError } from "./errors";

export const MAX_ATTEMPTS = 3;

export async function runWithRetries<T>(
  execute: (attempt: number) => Promise<T>,
  baseDelayMs: number,
  onFailure?: (failure: PullerError, attempt: number, delayMs?: number) => void
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await execute(attempt);
    } catch (error) {
      const failure = classifyError(error);
      const delayMs =
        failure.retryable && attempt < MAX_ATTEMPTS
          ? baseDelayMs * attempt
          : undefined;
      onFailure?.(failure, attempt, delayMs);
      if (delayMs === undefined) throw failure;
      await sleep(delayMs);
    }
  }
}
