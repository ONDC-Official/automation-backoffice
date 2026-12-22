import { Router } from "express";
import {
  getValidationSummary,
  refreshValidationSummary,
} from "../controllers/validationSummaryController";
import validateToken, { requireCurrentAdmin } from "../middleware/index";

const router = Router();

router.use(validateToken);

router.get("/", getValidationSummary);
router.post("/refresh", requireCurrentAdmin, refreshValidationSummary);

export default router;
