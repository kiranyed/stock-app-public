import { createServer, RequestListener, Server } from "http";
import { AddressInfo } from "net";
import { addressUrl, listenAll } from "../../startup/listen";
import { settings } from "../../shared/settings";

/** 192.0.2.0/24 is set aside for documentation (RFC 5737): no machine has it, like ::1 on one without IPv6. */
const NOT_HERE = "192.0.2.1";
const hello: RequestListener = (_req, res) => res.end("hello");

let opened: Server[] = [];
const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  await Promise.all(opened.filter((s) => s.listening).map(close));
  opened = [];
  vi.restoreAllMocks();
});

const listen = async (...args: Parameters<typeof listenAll>) => {
  const servers = await listenAll(...args);
  opened.push(...servers);
  return servers;
};

const portOf = (server: Server) => (server.address() as AddressInfo).port;

/** A port nothing listens on right now. */
const freePort = async () => {
  const probe = createServer(hello);
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = portOf(probe);
  await close(probe);
  return port;
};

describe("listenAll", () => {
  it("LISTEN_HOST=localhost (the self-hosted default) listens on 127.0.0.1 and ::1, on one port", async () => {
    const saved = process.env.LISTEN_HOST;
    delete process.env.LISTEN_HOST;
    try {
      const servers = await listen(hello, 0, settings().listen);
      const urls = servers.map(addressUrl);
      const port = portOf(servers[0]);
      expect(urls[0]).toBe(`http://127.0.0.1:${port}`);
      // a machine without IPv6 has only the first; this one has both if it has ::1
      if (servers.length > 1) expect(urls[1]).toBe(`http://[::1]:${port}`);
      for (const url of [...urls, `http://localhost:${port}`]) {
        expect(await (await fetch(url)).text()).toBe("hello");
      }
    } finally {
      if (saved === undefined) delete process.env.LISTEN_HOST;
      else process.env.LISTEN_HOST = saved;
    }
  });

  it("skips an optional address the machine doesn't have, with a warning", async () => {
    const servers = await listen(hello, 0, [
      { host: NOT_HERE, optional: true },
      { host: "127.0.0.1", optional: true },
    ]);
    expect(servers.map(addressUrl)).toEqual([`http://127.0.0.1:${portOf(servers[0])}`]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(`not listening on ${NOT_HERE}`));
  });

  it("fails on a required address the machine doesn't have, and closes what it opened", async () => {
    const port = await freePort();
    const err = await listenAll(hello, port, [
      { host: "127.0.0.1", optional: false },
      { host: NOT_HERE, optional: false },
    ]).catch((e) => e);
    expect(err).toMatchObject({ code: "EADDRNOTAVAIL" });
    // 127.0.0.1:<port> was closed again, so it can be listened on
    const again = await listen(hello, port, [{ host: "127.0.0.1", optional: false }]);
    expect(portOf(again[0])).toBe(port);
  });

  it("fails when it can listen on none of them", async () => {
    await expect(listenAll(hello, 0, [{ host: NOT_HERE, optional: true }])).rejects.toThrow(
      `Could not listen on any of ${NOT_HERE} (LISTEN_HOST)`,
    );
  });

  it("fails when the port is taken, even on an optional address", async () => {
    const taken = createServer(hello);
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    opened.push(taken);
    const port = portOf(taken);
    const err = await listenAll(hello, port, [{ host: "127.0.0.1", optional: true }]).catch((e) => e);
    expect(err).toMatchObject({ code: "EADDRINUSE" });
  });

  it("uses the given port", async () => {
    const port = await freePort();
    const servers = await listen(hello, port, [{ host: "127.0.0.1", optional: false }]);
    expect(portOf(servers[0])).toBe(port);
  });
});
