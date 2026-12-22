import { Router } from "express";
import sessionRoutes from "./sessionRoutes"; // Import session-related routes
import authRoutes from "./authRoutes";
import adminRoutes from "./adminRoutes";
import validationSummaryRoutes from "./validationSummaryRoutes";

const router = Router();

router.get("/health", (_req, res) => res.json({ status: "ok" }));

// Mount session-related routes
router.use("/sessions", sessionRoutes);
router.use("/auth", authRoutes);
router.use("/admin", adminRoutes);
router.use("/validation-summary", validationSummaryRoutes);

export default router;
