import { Server } from "http";
import path from "path";
import express, { Express } from "express";
import { IListenAddress } from "../shared/settings";
import { addressUrl, listenAll } from "./listen";

import appRouter from "../routers/app-router"; // Central router for all other routers
import userRouter from "../routers/user-router";
import { localTokenRoute } from "../routers/schwab-router";
import { corsMiddleware } from "../middleware/cors-middleware";
import { errorCatcher, errorMiddleware } from "../middleware/error-middleware";

class AppServer {
  private readonly SERVER_START_MSG = "Server started on ";
  public app: Express;

  constructor() {
    this.app = express();
    this.configureMiddleware();
    this.setupRoutes();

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
    this.app.get("/schwab-token", ...localTokenRoute); // other programs on this machine only; see schwab-router.ts
    this.app.use(errorCatcher, errorMiddleware); // e.g. malformed JSON bodies, which fail before any router
  }

  private serveFrontEndProd(): void {
    const dir = path.join(__dirname, "../public/react/test-prod/");
    this.app.set("views", dir);
    this.app.use(express.static(dir));

    this.app.get(/.*/, (_, res) => {
      res.sendFile("index.html", { root: dir });
    });
  }

  /** Listens on each address (`LISTEN_HOST`, read by the caller from settings) at `port`. */
  public async start(port: number, addresses: IListenAddress[]): Promise<Server[]> {
    const servers = await listenAll(this.app, port, addresses);
    console.log(this.SERVER_START_MSG + servers.map(addressUrl).join(", "));
    return servers;
  }

  public getExpressInstance() {
    return this.app;
  }
}

export default AppServer;
