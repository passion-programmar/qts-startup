// The QTS plugin's MCP server (2026-12-21): Streamable HTTP at /api/mcp, the way ChatGPT's "Add
// custom MCP server" connects. Each POST carries JSON-RPC 2.0 messages and gets one JSON answer: no
// event streams and no sessions, which suits Vercel's short-lived functions. It offers tools only.
// Kept free of database and Next.js code, so it is tested on its own.

export type McpToolResult = {
  content: { type: "text"; text: string }[];
  isError: boolean;
};

export type McpTool = {
  definition: {
    name: string;
    title?: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations?: Record<string, unknown>;
  };
  call(args: unknown): Promise<McpToolResult>;
};

export type McpServer = {
  info: { name: string; title: string; version: string };
  instructions: string;
  tools: McpTool[];
};

/** Protocol versions this server speaks, newest first; a client gets its own when it is one of them. */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

type JsonRpcId = string | number;
type JsonRpcAnswer =
  | { jsonrpc: "2.0"; id: JsonRpcId | null; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId | null; error: { code: number; message: string } };

export const JSON_RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function jsonRpcError(id: JsonRpcId | null, code: number, message: string): JsonRpcAnswer {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function handleMessage(message: unknown, server: McpServer): Promise<JsonRpcAnswer | null> {
  if (!isRecord(message)) return jsonRpcError(null, JSON_RPC_ERRORS.invalidRequest, "Invalid request.");
  const id = typeof message.id === "string" || typeof message.id === "number" ? message.id : null;
  // A client's answer to a request of ours (this server sends none) or a notification: nothing to say.
  if (typeof message.method !== "string") {
    return "result" in message || "error" in message ? null : jsonRpcError(id, JSON_RPC_ERRORS.invalidRequest, "Invalid request.");
  }
  if (id === null) return null;
  const params = isRecord(message.params) ? message.params : {};
  const reply = (result: unknown): JsonRpcAnswer => ({ jsonrpc: "2.0", id, result });
  switch (message.method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const protocolVersion = MCP_PROTOCOL_VERSIONS.find((version) => version === asked) ?? MCP_PROTOCOL_VERSIONS[0];
      return reply({
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: server.info,
        instructions: server.instructions,
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: server.tools.map((tool) => tool.definition) });
    case "tools/call": {
      const tool = server.tools.find((candidate) => candidate.definition.name === params.name);
      if (!tool) return jsonRpcError(id, JSON_RPC_ERRORS.invalidParams, `Unknown tool: ${String(params.name ?? "")}`.slice(0, 200));
      try {
        return reply(await tool.call(params.arguments ?? {}));
      } catch (error) {
        console.error(`[QTS plugin] The ${tool.definition.name} tool failed.`, error);
        return reply({
          content: [{ type: "text", text: "Not saved: QTS could not run this tool just now. Call it again with the same values in a moment." }],
          isError: true,
        } satisfies McpToolResult);
      }
    }
    // Not offered (no capability says so), but answered empty in case a client asks anyway.
    case "resources/list":
      return reply({ resources: [] });
    case "resources/templates/list":
      return reply({ resourceTemplates: [] });
    case "prompts/list":
      return reply({ prompts: [] });
    default:
      return jsonRpcError(id, JSON_RPC_ERRORS.methodNotFound, `Method not found: ${message.method}`.slice(0, 200));
  }
}

/**
 * One POST's JSON (a message or a batch) → the JSON to answer with, or null when nothing needs an
 * answer (notifications only: the route then answers 202 Accepted with no body).
 */
export async function handleMcpBody(body: unknown, server: McpServer): Promise<unknown> {
  if (Array.isArray(body)) {
    if (!body.length) return jsonRpcError(null, JSON_RPC_ERRORS.invalidRequest, "Empty batch.");
    const answers = (await Promise.all(body.slice(0, 20).map((message) => handleMessage(message, server)))).filter(Boolean);
    return answers.length ? answers : null;
  }
  return handleMessage(body, server);
}
