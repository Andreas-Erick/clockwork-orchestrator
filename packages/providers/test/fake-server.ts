import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";

export type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void | Promise<void>;

/** A real HTTP server on an ephemeral port: tests mock at the transport boundary only. */
export async function startFakeServer(handler: Handler): Promise<{ url: string; close: () => Promise<void>; requests: { url: string; body: string }[] }> {
  const requests: { url: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      requests.push({ url: req.url ?? "", body });
      void handler(req, body, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * A dead engine: the port stays held, so a parallel worker's listen(0) can never be handed it, and every
 * connection is reset at once. Providers treat ECONNRESET like ECONNREFUSED (providers/src/http.ts), so this is
 * indistinguishable from "nothing listening" without the free-then-reuse race of releasing the port.
 */
export async function refusingServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const s = createTcpServer((socket) => socket.resetAndDestroy());
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((resolve) => s.close(() => resolve())) };
}
