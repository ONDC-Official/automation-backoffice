import axios from "axios";

// Reduces an HTTP client error to fields that are safe to log. The error object
// itself also carries the request configuration, so it must not be logged.
export const describeHttpError = (error: unknown): Record<string, unknown> => {
  if (axios.isAxiosError(error)) {
    return { status: error.response?.status, code: error.code };
  }
  return { name: error instanceof Error ? error.name : "UnknownError" };
};
