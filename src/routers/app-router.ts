import { Router } from "express";
import { authMiddleware } from "../middleware/auth-middleware";
import { errorCatcher, errorMiddleware } from "../middleware/error-middleware";
import runRouter from "./run-router";
import strategyRouter from "./strategy-router";
import analysisRouter from "./analysis-router";
import transactionRouter from "./transaction-router";
import groupRouter from "./group-router";
import schwabRouter from "./schwab-router";
import settingsRouter from "./settings-router";

const router = Router();

// Middleware (CORS is applied by AppServer, from CORS_ORIGINS)
router.use(authMiddleware);

// Routes
router.use("/group", groupRouter);
router.use("/strategy", strategyRouter);
router.use("/analysis", analysisRouter);
router.use("/run", runRouter);
router.use("/transaction", transactionRouter);
router.use("/schwab", schwabRouter);
router.use("/settings", settingsRouter);
router.use(errorCatcher);
router.use(errorMiddleware);
export default router;
