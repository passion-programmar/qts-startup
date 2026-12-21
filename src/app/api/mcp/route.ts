import { NextResponse } from "next/server";
import { handleMcpBody, JSON_RPC_ERRORS, jsonRpcError } from "@/server/mcp/mcp-protocol";
import { qtsPluginServer } from "@/server/mcp/qts-plugin";

// The QTS Resume Generator plugin for ChatGPT (Plugins → Add custom MCP server, this address, "No
// authentication"): Streamable HTTP, JSON answers only. Each save is allowed by its run's save token
// alone (src/server/mcp/qts-plugin.ts). Other methods (a GET for an event stream) get 405 from Next.js.

const maxBodyBytes = 2 * 1024 * 1024;
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBodyBytes) {
    return NextResponse.json(jsonRpcError(null, JSON_RPC_ERRORS.invalidRequest, "Request too large."), { status: 413, headers: noStore });
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > maxBodyBytes) {
      return NextResponse.json(jsonRpcError(null, JSON_RPC_ERRORS.invalidRequest, "Request too large."), { status: 413, headers: noStore });
    }
    body = JSON.parse(text);
  } catch {
    return NextResponse.json(jsonRpcError(null, JSON_RPC_ERRORS.parse, "Parse error."), { status: 400, headers: noStore });
  }
  const answer = await handleMcpBody(body, qtsPluginServer);
  if (answer === null) return new Response(null, { status: 202, headers: noStore });
  return NextResponse.json(answer, { headers: noStore });
}
