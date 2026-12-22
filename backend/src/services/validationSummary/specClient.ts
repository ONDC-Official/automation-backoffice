import axios from "axios";
import { validationSummaryConfig } from "../../config/validationSummaryConfig";
import { logError } from "../../config/winstonConfig";
import { describeHttpError } from "../../utils/httpError";
import { SafeError } from "./safeError";

const { request } = validationSummaryConfig;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;

export interface BuildRef {
  domain: string;
  version: string;
}

export interface BuildMeta {
  buildHash?: string;
  branch?: string;
  builtAt?: Date;
}

export class SpecServiceError extends SafeError {
  constructor(
    message: string,
    /** True when the service itself could not be reached or is failing. */
    readonly outage = false
  ) {
    super(message);
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const toSpecServiceError = (error: unknown): SpecServiceError => {
  if (!axios.isAxiosError(error)) {
    return new SpecServiceError("The DB service request failed");
  }
  const status = error.response?.status;
  if (status === 401 || status === 403) {
    return new SpecServiceError("The DB service refused access", true);
  }
  if (status) {
    return new SpecServiceError(
      `The DB service replied with status ${status}`,
      status >= 500 || status === 429
    );
  }
  if (error.message.includes("maxContentLength")) {
    return new SpecServiceError("The DB service response is too large");
  }
  return new SpecServiceError("The DB service could not be reached", true);
};

const canRetry = (error: unknown): boolean => {
  if (!axios.isAxiosError(error)) return false;
  const status = error.response?.status;
  if (status) return status >= 500 || status === 429;
  return !error.message.includes("maxContentLength");
};

/**
 * The only place that uses the DB service key for specs. It sends GET requests
 * to fixed paths and returns the body as bytes.
 */
const get = async (
  path: string,
  params?: Record<string, string>
): Promise<Buffer> => {
  const base = (process.env.DB_SERVICE || "").replace(/\/+$/, "");
  if (!base) throw new SpecServiceError("DB_SERVICE is not set", true);

  for (let attempt = 1; ; attempt++) {
    try {
      const response = await axios.get<Buffer>(`${base}${path}`, {
        params,
        headers: { "x-api-key": process.env.DB_KEY || "" },
        responseType: "arraybuffer",
        timeout: request.timeoutMs,
        // `timeout` does not cover a connection that never opens.
        signal: AbortSignal.timeout(request.timeoutMs),
        maxContentLength: request.maxResponseBytes,
        maxRedirects: 0,
      });
      return response.data;
    } catch (error) {
      if (attempt >= request.attempts || !canRetry(error)) {
        logError({
          message: "DB service spec request failed",
          meta: { path, attempt, ...describeHttpError(error) },
        });
        throw toSpecServiceError(error);
      }
      await wait(request.retryDelayMs * 4 ** (attempt - 1));
    }
  }
};

const parseJson = (body: Buffer): any => {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new SpecServiceError("The DB service sent a reply that is not JSON");
  }
};

const specPath = ({ domain, version }: BuildRef) =>
  `/protocol-specs/specs/${encodeURIComponent(domain)}/${encodeURIComponent(
    version
  )}`;

export const listBuilds = async (): Promise<BuildRef[]> => {
  const groups = parseJson(await get("/protocol-specs/builds"));
  if (!Array.isArray(groups)) {
    throw new SpecServiceError("The DB service sent an unexpected build list");
  }

  const builds = new Map<string, BuildRef>();
  let ignored = 0;
  for (const group of groups) {
    const versions = Array.isArray(group?.version) ? group.version : [];
    for (const entry of versions) {
      const domain = group.key;
      const version = entry?.key;
      if (
        typeof domain === "string" &&
        typeof version === "string" &&
        NAME_PATTERN.test(domain) &&
        NAME_PATTERN.test(version)
      ) {
        builds.set(`${domain} ${version}`, { domain, version });
      } else {
        ignored++;
      }
    }
  }
  if (ignored > 0) {
    logError({
      message: "Ignored builds with an unexpected domain or version",
      meta: { ignored },
    });
  }
  // An empty list would hide every row, so it is treated as a fault.
  if (builds.size === 0) {
    throw new SpecServiceError("The DB service returned no builds");
  }
  return [...builds.values()];
};

export const getBuildMeta = async (build: BuildRef): Promise<BuildMeta> => {
  const { meta } = parseJson(await get(specPath(build), { include: "meta" }));
  if (!meta || typeof meta !== "object") {
    throw new SpecServiceError("The DB service has no details for this build");
  }
  const builtAt = new Date(meta.ingestedAt);
  return {
    buildHash: typeof meta.buildHash === "string" ? meta.buildHash : undefined,
    branch: typeof meta.branchName === "string" ? meta.branchName : undefined,
    builtAt: Number.isNaN(builtAt.getTime()) ? undefined : builtAt,
  };
};

// These replies can be many megabytes, so the worker thread parses them.
export const getValidationTable = (build: BuildRef): Promise<Buffer> =>
  get(specPath(build), { include: "validationTable" });

export const getFlows = (build: BuildRef): Promise<Buffer> =>
  get(specPath(build), { include: "flows" });
