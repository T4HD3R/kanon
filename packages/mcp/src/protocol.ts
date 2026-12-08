import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { executeKanonMcpTool, KANON_MCP_TOOLS } from "./tools.js";

const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2024-11-05"]);
const KNOWN_TOOL_NAMES = new Set(KANON_MCP_TOOLS.map((t) => t.name));

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpServerOptions {
  version?: string | undefined;
  defaultCwd?: string | undefined;
  input?: Readable | undefined;
  output?: Writable | undefined;
  errorOutput?: Writable | undefined;
}

function isValidRequestId(val: unknown): val is string | number {
  return (
    (typeof val === "string" && val.length > 0) || (typeof val === "number" && Number.isFinite(val))
  );
}

/**
 * Handles a single parsed JSON-RPC 2.0 MCP message and returns a response object
 * (or `undefined` for JSON-RPC notifications that omit `id`).
 */
export async function handleMcpJsonRpcMessage(
  msg: unknown,
  options?: { version?: string | undefined; defaultCwd?: string | undefined },
): Promise<JsonRpcResponse | undefined> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request object." },
    };
  }

  const req = msg as Record<string, unknown>;
  const hasId = "id" in req && req["id"] !== undefined;
  if (hasId && !isValidRequestId(req["id"])) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32600,
        message: "JSON-RPC request id must be a non-empty string or finite number.",
      },
    };
  }
  const id: string | number | null = hasId ? (req["id"] as string | number) : null;

  if (req["jsonrpc"] !== "2.0" || typeof req["method"] !== "string" || req["method"].length === 0) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Malformed JSON-RPC 2.0 envelope." },
    };
  }

  // Notifications carry no `id` and expect zero response frames
  if (!hasId) {
    return undefined;
  }

  const params =
    req["params"] && typeof req["params"] === "object" && !Array.isArray(req["params"])
      ? (req["params"] as Record<string, unknown>)
      : undefined;

  switch (req["method"]) {
    case "initialize": {
      const requestedVersion =
        typeof params?.["protocolVersion"] === "string" ? params["protocolVersion"] : undefined;
      const negotiatedVersion =
        requestedVersion && SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
          ? requestedVersion
          : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiatedVersion,
          capabilities: {
            tools: {
              listChanged: false,
            },
          },
          serverInfo: {
            name: "kanon-ui",
            version: options?.version ?? "0.1.0",
          },
        },
      };
    }

    case "ping":
      return {
        jsonrpc: "2.0",
        id,
        result: {},
      };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: KANON_MCP_TOOLS,
        },
      };

    case "tools/call": {
      const toolName = params?.["name"];
      if (typeof toolName !== "string" || toolName.length === 0) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32602,
            message: 'Missing required string parameter "name" for tools/call.',
          },
        };
      }
      if (!KNOWN_TOOL_NAMES.has(toolName)) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32602,
            message: `Unknown Kanon MCP tool "${toolName}".`,
          },
        };
      }
      const toolArgs = params?.["arguments"] ?? {};
      const result = await executeKanonMcpTool(toolName, toolArgs, options?.defaultCwd);
      return {
        jsonrpc: "2.0",
        id,
        result,
      };
    }

    default:
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: `Method not found: "${req["method"]}".`,
        },
      };
  }
}

function ignoreStreamError(): void {
  // Guard stdio streams against abrupt client close (e.g. EPIPE)
}

/**
 * Starts the zero-dependency newline-delimited JSON-RPC 2.0 `stdio` MCP Server.
 * Serializes incoming messages in arrival order so pipelined tool calls observe prior writes.
 */
export function startKanonMcpServer(options?: McpServerOptions): {
  close: () => void;
  done: Promise<void>;
} {
  const input = options?.input ?? process.stdin;
  const output = options?.output ?? process.stdout;
  const errorOutput = options?.errorOutput ?? process.stderr;

  output.on("error", ignoreStreamError);
  errorOutput.on("error", ignoreStreamError);

  const rl = createInterface({
    input,
    crlfDelay: Number.POSITIVE_INFINITY,
  });

  let queue = Promise.resolve();

  const writeFrame = (frame: JsonRpcResponse): void => {
    if (!output.destroyed && output.writable) {
      output.write(`${JSON.stringify(frame)}\n`);
    }
  };

  rl.on("line", (rawLine) => {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!errorOutput.destroyed && errorOutput.writable) {
        errorOutput.write(`[kanon-mcp] Parse error: ${msg}\n`);
      }
      queue = queue.then(() => {
        writeFrame({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
      });
      return;
    }

    const fallbackId =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)["id"]
        : undefined;

    queue = queue
      .then(() =>
        handleMcpJsonRpcMessage(parsed, {
          version: options?.version,
          defaultCwd: options?.defaultCwd,
        }),
      )
      .then((res) => {
        if (res) {
          writeFrame(res);
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!errorOutput.destroyed && errorOutput.writable) {
          errorOutput.write(`[kanon-mcp] Internal error: ${msg}\n`);
        }
        // Always emit a JSON-RPC -32603 frame for requests carrying an id so the client never hangs
        if (isValidRequestId(fallbackId)) {
          writeFrame({
            jsonrpc: "2.0",
            id: fallbackId,
            error: { code: -32603, message: `Internal error: ${msg}` },
          });
        }
      });
  });

  const done = new Promise<void>((resolve) => {
    rl.on("close", () => {
      void queue.finally(() => {
        output.removeListener("error", ignoreStreamError);
        errorOutput.removeListener("error", ignoreStreamError);
        resolve();
      });
    });
  });

  return {
    close: () => rl.close(),
    done,
  };
}
