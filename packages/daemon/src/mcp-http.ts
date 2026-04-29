import { randomUUID } from "node:crypto";
import type { Server as HttpServer } from "node:http";

import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

import type { DaemonConfig, DaemonMcpHttpConfig } from "./config";
import { DaemonLogger } from "./logger";
import { createDaemonMcpServer, type DaemonMcpBridge } from "./mcp-server";

type DaemonMcpHttpSession = {
  closed: boolean;
  server: McpServer;
  transport: StreamableHTTPServerTransport;
};

type HttpRequest = Parameters<StreamableHTTPServerTransport["handleRequest"]>[0];
type HttpResponse = Parameters<StreamableHTTPServerTransport["handleRequest"]>[1];

export type DaemonMcpHttpServerHandle = {
  close: () => Promise<void>;
  url: string;
};

export async function startDaemonMcpHttpServer(
  daemon: DaemonMcpBridge,
  daemonConfig: Pick<DaemonConfig, "daemonId" | "version">,
  httpConfig: DaemonMcpHttpConfig,
  logger: DaemonLogger = new DaemonLogger()
): Promise<DaemonMcpHttpServerHandle> {
  const sessions = new Map<string, DaemonMcpHttpSession>();
  const app = createMcpExpressApp({
    host: httpConfig.host,
    ...(httpConfig.allowedHosts ? { allowedHosts: httpConfig.allowedHosts } : {})
  });
  let closed = false;

  const closeSession = async (
    session: DaemonMcpHttpSession,
    reason: string,
    options: { closeTransport: boolean }
  ): Promise<void> => {
    if (session.closed) {
      return;
    }

    session.closed = true;
    const sessionId = session.transport.sessionId;
    if (sessionId && sessions.get(sessionId) === session) {
      sessions.delete(sessionId);
    }

    await session.server.close().catch(() => undefined);
    if (options.closeTransport) {
      await session.transport.close().catch(() => undefined);
    }

    logger.info("mcp session closed", {
      daemonId: daemonConfig.daemonId,
      sessionId,
      reason
    });
  };

  const createSession = async (): Promise<DaemonMcpHttpSession> => {
    let session: DaemonMcpHttpSession | undefined;
    const server = createDaemonMcpServer(daemon, daemonConfig);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sessionId) => {
        if (!session) {
          return;
        }

        sessions.set(sessionId, session);
        logger.info("mcp session initialized", {
          daemonId: daemonConfig.daemonId,
          sessionId
        });
      }
    });

    session = {
      closed: false,
      server,
      transport
    };

    transport.onclose = () => {
      void closeSession(session, "transport-closed", {
        closeTransport: false
      });
    };
    transport.onerror = (error) => {
      logger.warn("mcp transport error", {
        daemonId: daemonConfig.daemonId,
        sessionId: session?.transport.sessionId,
        error: error.message
      });
    };

    await (server.connect as (serverTransport: unknown) => Promise<void>)(transport);
    return session;
  };

  app.post(httpConfig.path, async (req: HttpRequest, res: HttpResponse) => {
    const sessionId = readSessionId(req.headers["mcp-session-id"]);
    const body = (req as HttpRequest & { body: unknown }).body;

    try {
      if (sessionId) {
        const session = sessions.get(sessionId);
        if (!session) {
          writeJsonRpcError(res, 404, -32001, `Session ${sessionId} was not found.`);
          return;
        }

        await session.transport.handleRequest(req, res, body);
        return;
      }

      if (!isInitializeRequest(body)) {
        writeJsonRpcError(res, 400, -32000, "Initialization request required when no MCP session id is provided.");
        return;
      }

      const session = await createSession();
      try {
        await session.transport.handleRequest(req, res, body);
      } catch (error) {
        await closeSession(session, "initialization-failed", {
          closeTransport: true
        });
        throw error;
      }
    } catch (error) {
      logger.error("mcp http request failed", {
        daemonId: daemonConfig.daemonId,
        method: "POST",
        path: httpConfig.path,
        error: formatError(error)
      });

      if (!res.headersSent) {
        writeJsonRpcError(res, 500, -32603, "Internal server error.");
      }
    }
  });

  app.get(httpConfig.path, async (req: HttpRequest, res: HttpResponse) => {
    const sessionId = readSessionId(req.headers["mcp-session-id"]);
    if (!sessionId) {
      writeJsonRpcError(res, 400, -32000, "MCP session id is required for GET requests.");
      return;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      writeJsonRpcError(res, 404, -32001, `Session ${sessionId} was not found.`);
      return;
    }

    try {
      await session.transport.handleRequest(req, res);
    } catch (error) {
      logger.error("mcp http request failed", {
        daemonId: daemonConfig.daemonId,
        method: "GET",
        path: httpConfig.path,
        sessionId,
        error: formatError(error)
      });

      if (!res.headersSent) {
        writeJsonRpcError(res, 500, -32603, "Internal server error.");
      }
    }
  });

  app.delete(httpConfig.path, async (req: HttpRequest, res: HttpResponse) => {
    const sessionId = readSessionId(req.headers["mcp-session-id"]);
    if (!sessionId) {
      writeJsonRpcError(res, 400, -32000, "MCP session id is required for DELETE requests.");
      return;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      writeJsonRpcError(res, 404, -32001, `Session ${sessionId} was not found.`);
      return;
    }

    try {
      await session.transport.handleRequest(req, res);
    } catch (error) {
      logger.error("mcp http request failed", {
        daemonId: daemonConfig.daemonId,
        method: "DELETE",
        path: httpConfig.path,
        sessionId,
        error: formatError(error)
      });

      if (!res.headersSent) {
        writeJsonRpcError(res, 500, -32603, "Internal server error.");
      }
    }
  });

  const httpServer = await listen(app, httpConfig.host, httpConfig.port);
  const url = buildServerUrl(httpConfig.host, getBoundPort(httpServer), httpConfig.path);

  logger.info("mcp streamable http listening", {
    daemonId: daemonConfig.daemonId,
    host: httpConfig.host,
    port: getBoundPort(httpServer),
    path: httpConfig.path,
    url,
    allowedHosts: httpConfig.allowedHosts
  });

  return {
    url,
    close: async () => {
      if (closed) {
        return;
      }

      closed = true;

      await closeHttpServer(httpServer).catch(() => undefined);
      await Promise.all(
        [...sessions.values()].map((session) =>
          closeSession(session, "server-shutdown", {
            closeTransport: true
          })
        )
      );

      logger.info("mcp streamable http stopped", {
        daemonId: daemonConfig.daemonId,
        path: httpConfig.path
      });
    }
  };
}

function readSessionId(headerValue: string | string[] | undefined): string | undefined {
  if (typeof headerValue === "string" && headerValue.length > 0) {
    return headerValue;
  }

  return undefined;
}

function writeJsonRpcError(
  res: HttpResponse,
  status: number,
  code: number,
  message: string
): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({
    jsonrpc: "2.0",
    error: {
      code,
      message
    },
    id: null
  }));
}

async function listen(
  app: { listen: (port: number, host: string) => HttpServer },
  host: string,
  port: number
): Promise<HttpServer> {
  const server = app.listen(port, host);
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  return server;
}

function getBoundPort(server: HttpServer): number {
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("MCP HTTP server did not bind to a TCP port.");
  }

  return address.port;
}

function buildServerUrl(host: string, port: number, path: string): string {
  if (host === "::1") {
    return `http://[::1]:${port}${path}`;
  }

  if (host === "::" || host === "0.0.0.0") {
    return `http://127.0.0.1:${port}${path}`;
  }

  return `http://${host}:${port}${path}`;
}

async function closeHttpServer(server: HttpServer): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

function formatError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message
    };
  }

  return {
    message: String(error)
  };
}
