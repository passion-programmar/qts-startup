// The QTS plugin's MCP protocol handling on its own (no database): what ChatGPT's "Add custom MCP
// server" sends first (initialize, the initialized notification, tools/list), a tool call, and the
// errors a client can cause.
import assert from "node:assert/strict";
import test from "node:test";
import { handleMcpBody, MCP_PROTOCOL_VERSIONS, type McpServer } from "@/server/mcp/mcp-protocol";

// The parts of a JSON-RPC answer these tests read.
type Answer = {
  id: number | string | null;
  result: {
    protocolVersion: string;
    capabilities: unknown;
    serverInfo: unknown;
    instructions: string;
    tools: { name: string }[];
    content: { text: string }[];
    isError: boolean;
  };
  error: { code: number };
};

const calls: unknown[] = [];
const server: McpServer = {
  info: { name: "test-server", title: "Test", version: "1.0.0" },
  instructions: "Use echo.",
  tools: [{
    definition: { name: "echo", description: "Echoes.", inputSchema: { type: "object" } },
    async call(args) {
      calls.push(args);
      if ((args as { fail?: boolean }).fail) throw new Error("boom");
      return { content: [{ type: "text", text: "ok" }], isError: false };
    },
  }],
};
const request = (id: number | string, method: string, params?: unknown) => ({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });

test("initialize answers with the client's protocol version when it is supported, else the newest", async () => {
  const known = await handleMcpBody(request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } }), server) as Answer;
  assert.equal(known.id, 1);
  assert.equal(known.result.protocolVersion, "2025-06-18");
  assert.deepEqual(known.result.capabilities, { tools: { listChanged: false } });
  assert.deepEqual(known.result.serverInfo, server.info);
  assert.equal(known.result.instructions, "Use echo.");
  const unknown = await handleMcpBody(request("a", "initialize", { protocolVersion: "1999-01-01" }), server) as Answer;
  assert.equal(unknown.id, "a");
  assert.equal(unknown.result.protocolVersion, MCP_PROTOCOL_VERSIONS[0]);
});

test("notifications and client responses need no answer; ping answers empty", async () => {
  assert.equal(await handleMcpBody({ jsonrpc: "2.0", method: "notifications/initialized" }, server), null);
  assert.equal(await handleMcpBody({ jsonrpc: "2.0", id: 9, result: {} }, server), null);
  assert.deepEqual(await handleMcpBody(request(2, "ping"), server), { jsonrpc: "2.0", id: 2, result: {} });
});

test("tools/list lists the tools; tools/call runs one, and a failing tool says so without an exception", async () => {
  const listed = await handleMcpBody(request(3, "tools/list"), server) as Answer;
  assert.deepEqual(listed.result.tools.map((tool: { name: string }) => tool.name), ["echo"]);
  const called = await handleMcpBody(request(4, "tools/call", { name: "echo", arguments: { x: 1 } }), server) as Answer;
  assert.deepEqual(called.result, { content: [{ type: "text", text: "ok" }], isError: false });
  assert.deepEqual(calls.at(-1), { x: 1 });
  const failed = await handleMcpBody(request(5, "tools/call", { name: "echo", arguments: { fail: true } }), server) as Answer;
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /^Not saved: /);
});

test("an unknown tool or method, and an invalid message, get JSON-RPC errors", async () => {
  const unknownTool = await handleMcpBody(request(6, "tools/call", { name: "nope" }), server) as Answer;
  assert.equal(unknownTool.error.code, -32602);
  const unknownMethod = await handleMcpBody(request(7, "sampling/createMessage"), server) as Answer;
  assert.equal(unknownMethod.error.code, -32601);
  const invalid = await handleMcpBody("hello", server) as Answer;
  assert.equal(invalid.error.code, -32600);
  const emptyBatch = await handleMcpBody([], server) as Answer;
  assert.equal(emptyBatch.error.code, -32600);
});

test("a batch answers its requests only; a batch of notifications needs no answer", async () => {
  const answers = await handleMcpBody([request(8, "ping"), { jsonrpc: "2.0", method: "notifications/initialized" }, request(9, "tools/list")], server) as Answer[];
  assert.deepEqual(answers.map((answer) => answer.id), [8, 9]);
  assert.equal(await handleMcpBody([{ jsonrpc: "2.0", method: "notifications/initialized" }], server), null);
});
