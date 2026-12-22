import { Request, Response } from "express";
import { logError } from "../config/winstonConfig";
import { startRun } from "../services/validationSummary/runManager";
import { readSummary } from "../services/validationSummary/summaryReader";

// GET /validation-summary — saved counts and the state of the latest run.
export const getValidationSummary = async (_req: Request, res: Response) => {
  try {
    res.status(200).json(await readSummary());
  } catch (error) {
    logError({ message: "Error reading the validation summary", error });
    res.status(500).json({ message: "An error occurred." });
  }
};

// POST /validation-summary/refresh — start a run in the background.
export const refreshValidationSummary = async (req: Request, res: Response) => {
  try {
    const result = await startRun({
      trigger: "manual",
      requestedBy: (req as any).user?.login,
    });
    if (result.outcome === "cooldown") {
      res.setHeader("Retry-After", result.retryAfterSeconds);
      res.status(429).json({
        message: "The counts were refreshed recently. Please try again later.",
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }
    res.status(202).json({ status: result.outcome });
  } catch (error) {
    logError({ message: "Error starting a validation summary run", error });
    res.status(500).json({ message: "An error occurred." });
  }
};
