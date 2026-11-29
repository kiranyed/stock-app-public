import { createServer, RequestListener, Server } from "http";
import { AddressInfo } from "net";
import { IListenAddress } from "../shared/settings";

/** What `listen` fails with when this machine has no such address: no IPv6, or an address that isn't its own. */
const NO_SUCH_ADDRESS = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]);

const listenOn = (server: Server, port: number, host: string) =>
  new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

/** `http://127.0.0.1:3001`, `http://[::1]:3001`. */
export const addressUrl = (server: Server) => {
  const { address, family, port } = server.address() as AddressInfo;
  return `http://${family === "IPv6" ? `[${address}]` : address}:${port}`;
};

/**
 * One HTTP server per address, all on the same port and all serving `handler`. An optional
 * address this machine doesn't have is skipped with a warning; anything else that fails (the
 * port is taken, a required address is missing) closes what was opened and rejects, and so
 * does ending up with no address at all. With port 0 the first server picks a free port and the
 * others use it too.
 */
export const listenAll = async (handler: RequestListener, port: number, addresses: IListenAddress[]) => {
  const servers: Server[] = [];
  let boundPort = port;
  try {
    for (const { host, optional } of addresses) {
      const server = createServer(handler);
      try {
        await listenOn(server, boundPort, host);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? "";
        if (!optional || !NO_SUCH_ADDRESS.has(code)) throw err;
        console.warn(`[startup] not listening on ${host}: this machine doesn't have that address (${code})`);
        continue;
      }
      servers.push(server);
      boundPort = (server.address() as AddressInfo).port;
    }
    if (!servers.length) {
      throw new Error(`Could not listen on any of ${addresses.map((a) => a.host).join(", ")} (LISTEN_HOST)`);
    }
    return servers;
  } catch (err) {
    await Promise.all(servers.map(close));
    throw err;
  }
};
