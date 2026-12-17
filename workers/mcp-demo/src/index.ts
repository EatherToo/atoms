// 骨架入口：JSON-RPC 工具与 CORS 按 docs/技术方案/10-Connectors与MCP.md 实现。
const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, accept, mcp-protocol-version, mcp-session-id",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

export default {
  fetch(request: Request): Response {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (new URL(request.url).pathname === "/health")
      return Response.json({ ok: true, data: { status: "ok" } }, { headers: CORS_HEADERS });
    return Response.json(
      { ok: false, error: { code: "NOT_FOUND", message: "not found" } },
      { status: 404, headers: CORS_HEADERS },
    );
  },
};
