import cors from "cors";
import { RequestHandler } from "express";
import { settings } from "../shared/settings";

/**
 * CORS for the REST API (`/api`, `/user`): only the origins in `CORS_ORIGINS`, none by default.
 *
 * The frontend doesn't need CORS: in production Express serves it from the API's own origin, and
 * in development the webpack dev server proxies its API calls, so the browser sees one origin
 * there too. An origin outside the list gets no CORS headers, so the browser keeps the answer
 * from the page; the request itself still needs the login token like any other.
 *
 * Read once, when the app is built; a change in `.env` needs a restart, like the other settings.
 */
export const corsMiddleware = (): RequestHandler => {
  const allowed = settings().corsOrigins;
  return cors({ origin: allowed.length ? allowed : false });
};
