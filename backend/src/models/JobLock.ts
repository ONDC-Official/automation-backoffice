import mongoose, { Schema } from "mongoose";

export interface IJobLock {
  _id: string;
  owner: string;
  expiresAt: Date;
}

const jobLockSchema = new Schema<IJobLock>({
  _id: { type: String, required: true },
  owner: { type: String, required: true },
  expiresAt: { type: Date, required: true },
});

export const JobLock = mongoose.model<IJobLock>("JobLock", jobLockSchema);
export default JobLock;
