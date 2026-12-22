import JobLock from "../models/JobLock";

const DUPLICATE_KEY = 11000;

export const isDuplicateKeyError = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === DUPLICATE_KEY;

/** Takes the lock if it is free or has expired. */
export const acquireLock = async (
  name: string,
  owner: string,
  ttlMs: number
): Promise<boolean> => {
  const now = Date.now();
  try {
    await JobLock.findOneAndUpdate(
      { _id: name, expiresAt: { $lte: new Date(now) } },
      { $set: { owner, expiresAt: new Date(now + ttlMs) } },
      { upsert: true }
    );
    return true;
  } catch (error) {
    // Another owner holds the lock, so the upsert could not insert a second one.
    if (isDuplicateKeyError(error)) return false;
    throw error;
  }
};

/** Returns false when the lock now belongs to another owner. */
export const renewLock = async (
  name: string,
  owner: string,
  ttlMs: number
): Promise<boolean> => {
  const result = await JobLock.updateOne(
    { _id: name, owner },
    { $set: { expiresAt: new Date(Date.now() + ttlMs) } }
  );
  return result.matchedCount === 1;
};

export const releaseLock = async (
  name: string,
  owner: string
): Promise<void> => {
  await JobLock.deleteOne({ _id: name, owner });
};
