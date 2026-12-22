import { NextFunction, Request, Response, Router } from "express";
import { StatusCodes } from "http-status-codes";
import { requireUserId as userOf } from "../middleware/shared-funcs";
import { ProviderService } from "../services/provider-service";
import { SettingsService } from "../services/settings-service";

/** Mounted at /api/settings, behind authMiddleware. */
const router = Router();

/** GET /api/settings → the install's data provider, alert channels and back-test settings */
const getSettings = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(StatusCodes.OK).json(await SettingsService.get(userOf(req)));
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/settings/market-data { provider } → switches the install's data provider (admin only),
 * and lists the caller's strategies it can't run. 409 while any run is active or paused.
 */
const switchProvider = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(StatusCodes.OK).json(await ProviderService.switchTo(userOf(req), req.body?.provider));
  } catch (error) {
    next(error);
  }
};

router.get("/", getSettings);
router.put("/market-data", switchProvider);

export { getSettings, switchProvider };
export default router;
