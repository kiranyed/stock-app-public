import { Server } from "http";
import path from "path";
import express, { Express } from "express";
import { IListenAddress } from "../shared/settings";
import { addressUrl, listenAll } from "./listen";

import appRouter from "../routers/app-router"; // Central router for all other routers
import userRouter from "../routers/user-router";
import { localTokenRoute } from "../routers/schwab-router";
import { localToolOnly } from "../middleware/local-tool-middleware";
import { mcpHttpHandler } from "../mcp/http";
import { corsMiddleware } from "../middleware/cors-middleware";
import { errorCatcher, errorMiddleware } from "../middleware/error-middleware";
import { checkPorts, settings } from "../shared/settings";
import Error404 from "../errors/error-404";

/** The listeners for local tools (`/schwab-token`, `/mcp`) bind only these. */
const LOCAL_TOOL_LISTEN_ADDRESSES: IListenAddress[] = [
  { host: "127.0.0.1", optional: true },
  { host: "::1", optional: true },
];

class AppServer {
  private readonly SERVER_START_MSG = "Server started on ";
  public app: Express;
  private readonly localTokenApp: Express;
  private readonly mcpApp: Express;

  constructor() {
    this.app = express();
    this.localTokenApp = express();
    this.configureMiddleware();
    this.setupRoutes();
    this.localTokenApp.get("/schwab-token", ...localTokenRoute);
    this.mcpApp = express();
    this.setupMcp();

    if (process.env.NODE_ENV !== "production") {
      this.app.get(/.*/, (_, res) => {
        res.status(404).send("Page or resource not found");
      });
    } else {
      this.serveFrontEndProd();
    }
  }

  private configureMiddleware(): void {
    this.app.use(express.json());
    this.app.use(express.urlencoded({ extended: true }));
  }

  private setupRoutes(): void {
    // CORS only where a browser on another origin might call: never on /schwab-token or the frontend's files
    const cors = corsMiddleware();
    this.app.use("/api", cors, appRouter); // Attach all routers under '/api'
    this.app.use("/user", cors, userRouter);
    // Keep an explicit 404 on the proxy-facing app; the token route only exists on a second,
    // loopback-only listener, so proxy configuration cannot expose it accidentally.
    this.app.get("/schwab-token", (_req, res) => res.status(404).json({ error: "Not found" }));
    // An API path no router knows is a JSON 404, not the frontend's index.html from the catch-all
    // below (production). /api checks the login first, so without a token it's still a 401.
    this.app.use(["/api", "/user"], (req, _res, next) => next(new Error404(`No route for ${req.method} ${req.baseUrl}${req.path}`)));
    this.app.use(errorCatcher, errorMiddleware); // e.g. malformed JSON bodies, which fail before any router
  }

  /**
   * MCP over Streamable HTTP, on its own loopback-only listener like /schwab-token, for the same
   * reason: no proxy in front of the main app can expose it. `localToolOnly` turns away browsers,
   * DNS rebinding and proxies, and asks for MCP_HTTP_SECRET as a bearer token when that is set.
   * The secret is checked before the body is parsed.
   */
  private setupMcp(): void {
    this.mcpApp.all(
      "/mcp",
      localToolOnly({ name: "/mcp", secret: () => process.env.MCP_HTTP_SECRET?.trim() }),
      express.json({ limit: "1mb" }),
      mcpHttpHandler,
    );
    this.mcpApp.use(errorCatcher, errorMiddleware); // malformed JSON bodies
  }

  private serveFrontEndProd(): void {
    const dir = path.join(__dirname, "../public/react/test-prod/");
    this.app.set("views", dir);
    this.app.use(express.static(dir));

    this.app.get(/.*/, (_, res) => {
      res.sendFile("index.html", { root: dir });
    });
  }

  /**
   * Listens on each address (`LISTEN_HOST`, read by the caller from settings) at `port`, and on
   * loopback at `localTokenPort` and `mcpPort` for the local tools that are turned on.
   */
  public async start(
    port: number,
    addresses: IListenAddress[],
    localTokenPort = settings().schwabTokenPort,
    mcpPort = settings().mcpPort,
  ): Promise<Server[]> {
    const { schwabTokenRoute, mcpHttp } = settings();
    checkPorts({ port, schwabTokenRoute, schwabTokenPort: localTokenPort, mcpHttp, mcpPort });
    const servers = await listenAll(this.app, port, addresses);
    const localTools: [Express, number][] = [];
    if (schwabTokenRoute) localTools.push([this.localTokenApp, localTokenPort]);
    if (mcpHttp) localTools.push([this.mcpApp, mcpPort]);
    try {
      for (const [app, localPort] of localTools) {
        servers.push(...(await listenAll(app, localPort, LOCAL_TOOL_LISTEN_ADDRESSES)));
      }
    } catch (err) {
      await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
      throw err;
    }
    console.log(this.SERVER_START_MSG + servers.map(addressUrl).join(", "));
    return servers;
  }

  public getExpressInstance() {
    return this.app;
  }

  /** Exposed for the real-server security tests; production starts it only on loopback. */
  public getLocalTokenExpressInstance() {
    return this.localTokenApp;
  }

  /** Exposed for the real-server tests; production starts it only on loopback. */
  public getMcpExpressInstance() {
    return this.mcpApp;
  }
}

export default AppServer;
