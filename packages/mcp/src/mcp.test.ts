import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { KANON_PATHS } from "@kanon-ui/core";
import { afterEach, describe, expect, it } from "vitest";
import { handleMcpJsonRpcMessage, KANON_MCP_TOOLS, startKanonMcpServer } from "./index.js";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kanon-mcp-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@kanon-ui/mcp stdio JSON-RPC 2.0 server", () => {
  it("handles initialize, tools/list, kanon_architect, kanon_inspect, kanon_check, and kanon_autopsy cleanly over stdio", async () => {
    const repo = createTempRepo({
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
      "src/styles/global.css": '@import "tailwindcss";\n',
      "src/components/ui/button.tsx": "export function Button() { return <button />; }\n",
    });

    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    const lines: string[] = [];
    let buffer = "";
    output.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const p of parts) {
        if (p.trim().length > 0) {
          lines.push(p);
        }
      }
    });

    const server = startKanonMcpServer({
      version: "2.0.0",
      defaultCwd: repo,
      input,
      output,
      errorOutput,
    });

    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "kanon_architect",
          arguments: {
            intent: "Desktop SQL Workbench",
            surface: "desktop-app",
            canon: "macos-vibrancy",
          },
        },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "kanon_inspect",
          arguments: { target: "DesktopWindowShell" },
        },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "kanon_check",
          arguments: {},
        },
      },
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "kanon_autopsy",
          arguments: {},
        },
      },
    ];

    for (const req of requests) {
      input.write(`${JSON.stringify(req)}\n`);
    }
    input.end();
    await server.done;

    // 6 requests with IDs -> strictly 6 valid JSON-RPC frames on stdout
    expect(lines).toHaveLength(6);
    const parsed = lines.map(
      (l) => JSON.parse(l) as { id: number; result?: Record<string, unknown> },
    );
    const byId = new Map(parsed.map((p) => [p.id, p]));

    expect(byId.get(1)?.result?.["protocolVersion"]).toBe("2025-06-18");
    expect((byId.get(2)?.result?.["tools"] as unknown[])?.length).toBe(KANON_MCP_TOOLS.length);

    const archContent = (
      byId.get(3)?.result?.["content"] as Array<{ text: string }> | undefined
    )?.[0]?.text;
    expect(archContent).toContain("DesktopWindowShell");

    const inspectContent = (
      byId.get(4)?.result?.["content"] as Array<{ text: string }> | undefined
    )?.[0]?.text;
    expect(inspectContent).toContain('"kind": "primitive"');

    const autopsyContent = (
      byId.get(6)?.result?.["content"] as Array<{ text: string }> | undefined
    )?.[0]?.text;
    expect(autopsyContent).toContain('"fidelityScore"');
    // kanon_architect refreshes .kanon/.cache/inventory.json & context.md
    expect(existsSync(path.join(repo, KANON_PATHS.inventory))).toBe(true);
    expect(existsSync(path.join(repo, KANON_PATHS.context))).toBe(true);
  });

  it("enforces JSON-RPC error codes, workspace cwd containment, and verifier SSRF guard", async () => {
    const repo = createTempRepo({
      "src/styles/global.css": '@import "tailwindcss";\n',
    });
    const outside = createTempRepo({
      "secret.txt": "outside workspace\n",
    });

    // Invalid id: null -> -32600
    const badId = await handleMcpJsonRpcMessage(
      { jsonrpc: "2.0", id: null, method: "ping" },
      { defaultCwd: repo },
    );
    expect(badId?.error?.code).toBe(-32600);

    // Unknown method -> -32601
    const unknownMethod = await handleMcpJsonRpcMessage(
      { jsonrpc: "2.0", id: 10, method: "resources/list" },
      { defaultCwd: repo },
    );
    expect(unknownMethod?.error?.code).toBe(-32601);

    // Unknown tool -> -32602 per MCP spec
    const unknownTool = await handleMcpJsonRpcMessage(
      { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "kanon_nonexistent" } },
      { defaultCwd: repo },
    );
    expect(unknownTool?.error?.code).toBe(-32602);

    // Ping succeeds
    const ping = await handleMcpJsonRpcMessage(
      { jsonrpc: "2.0", id: 12, method: "ping" },
      { defaultCwd: repo },
    );
    expect(ping?.result).toEqual({});

    // Escaping cwd outside server workspace is blocked with KANON_PATH_OUTSIDE_WORKSPACE
    const escapeCall = await handleMcpJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: { name: "kanon_check", arguments: { cwd: outside } },
      },
      { defaultCwd: repo },
    );
    const escapeResult = escapeCall?.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(escapeResult.isError).toBe(true);
    expect(escapeResult.content[0]?.text).toContain("KANON_PATH_OUTSIDE_WORKSPACE");

    // Verifier blocks file:// SSRF even before launching Playwright
    const ssrfCall = await handleMcpJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: { name: "kanon_verify", arguments: { url: "file:///etc/passwd" } },
      },
      { defaultCwd: repo },
    );
    const ssrfResult = ssrfCall?.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(ssrfResult.isError).toBe(true);
    expect(ssrfResult.content[0]?.text).toContain("KANON_UNSAFE_URL");

    // Malformed JSON line over stdio returns -32700 parse error without crashing
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    const frames: string[] = [];
    output.on("data", (chunk: Buffer) => frames.push(chunk.toString("utf8")));
    const server = startKanonMcpServer({ defaultCwd: repo, input, output, errorOutput });
    input.write("{invalid-json\n");
    input.end();
    await server.done;
    const parsedFrame = JSON.parse(frames.join("").trim()) as { error?: { code: number } };
    expect(parsedFrame.error?.code).toBe(-32700);
  });
});
