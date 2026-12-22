/** An error whose message may be stored and shown to signed-in users. */
export class SafeError extends Error {}

export const safeMessage = (error: unknown): string =>
  error instanceof SafeError ? error.message : "An unexpected error occurred";
