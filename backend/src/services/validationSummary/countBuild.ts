import { countL1 } from "./l1Counter";
import { analyseValidate, L2Analysis } from "./l2Analyser";
import type { ApiValidationCount } from "../../models/DomainValidationSummary";

export const WARNINGS = {
  noTable: "NO_VALIDATION_TABLE",
  tableOutdated: "VALIDATION_TABLE_OUTDATED",
  noFlows: "NO_FLOWS",
  l2Incomplete: "L2_INCOMPLETE",
} as const;

export interface BuildCounts {
  l1: number | null;
  l2: number;
  apis: ApiValidationCount[];
  warnings: string[];
  tableBuiltAt?: string;
}

const MAX_CODE_LENGTH = 1024 * 1024;
const UNREADABLE: L2Analysis = { failures: [], incomplete: true };

const analyse = (encoded: string): L2Analysis => {
  if (encoded.length > MAX_CODE_LENGTH) return UNREADABLE;
  try {
    return analyseValidate(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    return UNREADABLE;
  }
};

/**
 * Counts one build from the two DB service replies.
 *
 * L1: every rule in the validation table.
 * L2: every distinct failure per API, however many flow steps repeat it. Two
 *     failures are the same when their condition and message are the same.
 */
export const countBuild = (tableReply: any, flowsReply: any): BuildCounts => {
  const warnings: string[] = [];
  const apis = new Map<string, ApiValidationCount>();
  const entryFor = (api: string) => {
    let entry = apis.get(api);
    if (!entry) {
      entry = { api, l1: 0, l2: 0 };
      apis.set(api, entry);
    }
    return entry;
  };

  const stored = tableReply?.validationTable;
  let l1: number | null = null;
  if (stored) {
    l1 = 0;
    for (const { api, count } of countL1(stored.table)) {
      entryFor(api).l1 += count;
      l1 += count;
    }
  } else {
    warnings.push(WARNINGS.noTable);
  }

  const flows = flowsReply?.flows;
  if (!Array.isArray(flows)) throw new Error("The build has no list of flows");
  if (flows.length === 0) warnings.push(WARNINGS.noFlows);

  // The same code is often copied into many steps, so it is read only once.
  const analysed = new Map<string, L2Analysis>();
  const failuresByApi = new Map<string, Set<string>>();
  let incomplete = false;
  for (const flow of flows) {
    const steps = Array.isArray(flow?.config?.steps) ? flow.config.steps : [];
    for (const step of steps) {
      const encoded = step?.mock?.validate;
      if (typeof encoded !== "string" || encoded === "") continue;
      const api = typeof step.api === "string" ? step.api : "unknown";

      let analysis = analysed.get(encoded);
      if (!analysis) {
        analysis = analyse(encoded);
        analysed.set(encoded, analysis);
      }
      incomplete = incomplete || analysis.incomplete;

      let failures = failuresByApi.get(api);
      if (!failures) {
        failures = new Set();
        failuresByApi.set(api, failures);
      }
      for (const { condition, message } of analysis.failures) {
        failures.add(`${condition}\u0000${message}`);
      }
    }
  }
  if (incomplete) warnings.push(WARNINGS.l2Incomplete);

  let l2 = 0;
  for (const [api, failures] of failuresByApi) {
    entryFor(api).l2 = failures.size;
    l2 += failures.size;
  }

  return {
    l1,
    l2,
    apis: [...apis.values()].sort((a, b) => a.api.localeCompare(b.api)),
    warnings,
    tableBuiltAt:
      typeof stored?.ingestedAt === "string" ? stored.ingestedAt : undefined,
  };
};
