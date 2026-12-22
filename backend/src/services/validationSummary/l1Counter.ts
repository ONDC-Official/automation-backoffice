export interface ApiCount {
  api: string;
  count: number;
}

/**
 * Counts L1 rules from a stored validation table. The spec build has already
 * counted every rule per API in `numLeafTests`, so these only need collecting.
 */
export const countL1 = (table: unknown): ApiCount[] => {
  if (!table || typeof table !== "object" || Array.isArray(table)) {
    throw new Error("Validation table is missing or has an unexpected shape");
  }
  return Object.entries(table as Record<string, unknown>).map(
    ([api, action]) => {
      const count = (action as { numLeafTests?: unknown } | null)?.numLeafTests;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
        throw new Error("Validation table has an entry without a rule count");
      }
      return { api, count };
    }
  );
};
