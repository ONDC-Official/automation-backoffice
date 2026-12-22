import mongoose, { Schema } from "mongoose";
import { validationSummaryConfig } from "../config/validationSummaryConfig";

export type RunTrigger = "schedule" | "manual";
export type RunStatus = "running" | "succeeded" | "partial" | "failed";

export interface IValidationSummaryRun {
  trigger: RunTrigger;
  /** GitHub login of the admin who asked for a manual run. */
  requestedBy?: string;
  /** The scheduled minute. It is unique, so replicas cannot repeat a run. */
  scheduledFor?: Date;
  status: RunStatus;
  startedAt: Date;
  finishedAt?: Date;
  total: number;
  checked: number;
  updated: number;
  failed: number;
  /** Builds whose counts changed or could not be read, for the audit trail. */
  updatedBuilds: string[];
  failedBuilds: { build: string; error: string }[];
  error?: string;
}

const runSchema = new Schema<IValidationSummaryRun>({
  trigger: { type: String, enum: ["schedule", "manual"], required: true },
  requestedBy: { type: String },
  scheduledFor: { type: Date },
  status: {
    type: String,
    enum: ["running", "succeeded", "partial", "failed"],
    default: "running",
  },
  startedAt: { type: Date, required: true },
  finishedAt: { type: Date },
  total: { type: Number, default: 0 },
  checked: { type: Number, default: 0 },
  updated: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  updatedBuilds: { type: [String], default: [] },
  failedBuilds: {
    type: [{ _id: false, build: String, error: String }],
    default: [],
  },
  error: { type: String },
});

runSchema.index(
  { startedAt: -1 },
  { expireAfterSeconds: validationSummaryConfig.runHistoryDays * 24 * 60 * 60 }
);
runSchema.index({ scheduledFor: 1 }, { unique: true, sparse: true });

export const ValidationSummaryRun = mongoose.model<IValidationSummaryRun>(
  "ValidationSummaryRun",
  runSchema
);
export default ValidationSummaryRun;
