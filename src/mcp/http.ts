import { Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import BaseError from "../errors/base-error";
import { redactError } from "../shared/upstream-error";
import { UserService } from "../services/user-service";
import { createMcpServer } from "./mcp-server";

/** A JSON-RPC error with no request id, the way the SDK answers a request it can't take. */
const rpcError = (res: Response, status: number, message: string) => {
  if (res.headersSent) return;
  res.status(status).json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });
};

/**
 * POST /mcp: MCP over Streamable HTTP, stateless. Each request gets its own server and transport,
 * acting for the install's MCP user (MCP_USER_ID, MCP_USERNAME, or the only user), looked up on
 * each request so a user who signs up after the server started is found. Inside the web server,
 * so the tools that start and control live runs are on (`liveRuns`).
 *
 * Mounted only on the loopback-only MCP listener, behind `localToolOnly` (see AppServer).
 * Stateless, so there is no session to resume and no stream to open: GET and DELETE are 405.
 */
export const mcpHttpHandler = async (req: Request, res: Response) => {
  if (req.method !== "POST") {
    res.set("Allow", "POST");
    rpcError(res, 405, "Method not allowed");
    return;
  }

  let userId: number;
  try {
    userId = (await UserService.resolveLocalUser({ id: process.env.MCP_USER_ID, username: process.env.MCP_USERNAME })).id;
  } catch (err) {
    // our own errors say what to fix in .env ("no users yet", "more than one user")
    if (err instanceof BaseError) rpcError(res, 503, err.message);
    else {
      console.error("[mcp] could not pick the user:", redactError(err));
      rpcError(res, 500, "Internal server error");
    }
    return;
  }

  const server = createMcpServer(userId, process.env.npm_package_version, { liveRuns: true });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close().catch(() => undefined);
    server.close().catch(() => undefined);
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("[mcp] request failed:", redactError(err));
    rpcError(res, 500, "Internal server error");
  }
};
