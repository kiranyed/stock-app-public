import { Request } from "express";
import { notLocalReason } from "../../middleware/local-tool-middleware";

/** What a local tool sends, as Node's http server hands it over. */
const req = (remoteAddress: string, headers: Record<string, string> = {}, localPort = 3001) =>
  ({ socket: { remoteAddress, localPort }, headers: { host: "localhost:3001", ...headers } }) as unknown as Request;

describe("notLocalReason", () => {
  it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1"])("accepts a local tool connecting from %s", (address) => {
    expect(notLocalReason(req(address))).toBeUndefined();
  });

  it.each(["192.168.1.20", "10.0.0.5", "::ffff:192.168.1.20", "fe80::1", ""])(
    "refuses a connection from %s, whatever the headers say",
    (address) => {
      expect(notLocalReason(req(address))).toBe("not from loopback");
    },
  );

  it("ignores X-Forwarded-For when deciding where the connection came from (it's refused as a proxy anyway)", () => {
    expect(notLocalReason(req("192.168.1.20", { "x-forwarded-for": "127.0.0.1" }))).toBe("not from loopback");
    expect(notLocalReason(req("127.0.0.1", { "x-forwarded-for": "127.0.0.1" }))).toBe("through a proxy");
  });

  it("refuses a missing Host header", () => {
    const noHost = { socket: { remoteAddress: "127.0.0.1", localPort: 3001 }, headers: {} } as unknown as Request;
    expect(notLocalReason(noHost)).toBe("Host is not this machine");
  });

  it("checks the Host port against the port the request came in on", () => {
    expect(notLocalReason(req("127.0.0.1", { host: "localhost:3001" }, 3001))).toBeUndefined();
    expect(notLocalReason(req("127.0.0.1", { host: "localhost:3000" }, 3001))).toBe("Host is not this machine");
  });
});
