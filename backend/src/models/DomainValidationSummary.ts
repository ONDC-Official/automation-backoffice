import mongoose, { Schema } from "mongoose";

export interface ApiValidationCount {
  api: string;
  l1: number;
  l2: number;
}

export interface IDomainValidationSummary {
  domain: string;
  version: string;
  branch?: string;
  buildHash?: string;
  builtAt?: Date;
  /** Null when the build has no validation table. */
  l1: number | null;
  l2: number | null;
  apis: ApiValidationCount[];
  warnings: string[];
  counterVersion?: number;
  countedAt?: Date;
  /** Why the latest attempt failed. The counts are from the last good one. */
  lastError?: string;
  lastErrorAt?: Date;
  /** Set when the DB service no longer lists this build. */
  removedAt?: Date;
}

const summarySchema = new Schema<IDomainValidationSummary>(
  {
    domain: { type: String, required: true },
    version: { type: String, required: true },
    branch: { type: String },
    buildHash: { type: String },
    builtAt: { type: Date },
    l1: { type: Number, default: null },
    l2: { type: Number, default: null },
    apis: {
      type: [{ _id: false, api: String, l1: Number, l2: Number }],
      default: [],
    },
    warnings: { type: [String], default: [] },
    counterVersion: { type: Number },
    countedAt: { type: Date },
    lastError: { type: String },
    lastErrorAt: { type: Date },
    removedAt: { type: Date },
  },
  { timestamps: true }
);

summarySchema.index({ domain: 1, version: 1 }, { unique: true });

export const DomainValidationSummary = mongoose.model<IDomainValidationSummary>(
  "DomainValidationSummary",
  summarySchema
);
export default DomainValidationSummary;
