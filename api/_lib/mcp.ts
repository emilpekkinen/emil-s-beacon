/** Stateless MCP server over Streamable HTTP: every POST gets a plain JSON response. */
import type { Ctx } from "./context.js";
import { availableTools, getSharing } from "./data.js";
import { empty, json, type Req, type Res } from "./http.js";
import { authenticate, CORS, unauthorized, type Grant } from "./oauth.js";
import { OuraError } from "./oura.js";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const ENABLED_KEY = "h:mcp:enabled";
const LOG_KEY = "h:log";
const LOG_SIZE = 200;

const INSTRUCTIONS =
  "Read-only access to one person's Oura Ring health data (sleep, readiness, activity, workouts, heart rate and more), shared by them for coaching. " +
  "Start with get_daily_summary for an overview, then use the detailed tools for specifics. Dates are YYYY-MM-DD and ranges default to the last 7 days. " +
  "Scores are 0-100 (85+ optimal, 70-84 good, below 70 needs attention). The owner chooses which data types are shared, so some tools may be absent.";

export const isMcpEnabled = async (ctx: Ctx) => (await ctx.store.get(ENABLED_KEY)) !== "0";
export const setMcpEnabled = (ctx: Ctx, enabled: boolean) => ctx.store.set(ENABLED_KEY, enabled ? "1" : "0");

export interface LogEntry {
  at: number;
  client: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  ms: number;
  error?: string;
}

const record = async (ctx: Ctx, entry: LogEntry) => {
  await ctx.store.lpush(LOG_KEY, JSON.stringify(entry));
  await ctx.store.ltrim(LOG_KEY, 0, LOG_SIZE - 1);
};

export const readLog = async (ctx: Ctx): Promise<LogEntry[]> =>
  (await ctx.store.lrange(LOG_KEY, 0, LOG_SIZE - 1)).map((raw) => (typeof raw === "string" ? JSON.parse(raw) : raw) as LogEntry);

interface RpcMessage {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
}

const result = (id: RpcMessage["id"], value: unknown) => ({ jsonrpc: "2.0", id, result: value });
const rpcError = (id: RpcMessage["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const toolText = (value: string, isError = false) => ({ content: [{ type: "text", text: value }], isError });

const callTool = async (ctx: Ctx, grant: Grant, params: Record<string, unknown>) => {
  const name = typeof params.name === "string" ? params.name : "";
  const args = params.arguments && typeof params.arguments === "object" ? (params.arguments as Record<string, unknown>) : {};
  const started = ctx.now();
  const log = (ok: boolean, error?: string) =>
    record(ctx, { at: started, client: grant.clientName, tool: name, args, ok, ms: ctx.now() - started, ...(error ? { error } : {}) });

  if (!(await isMcpEnabled(ctx))) {
    await log(false, "MCP access is switched off");
    return toolText("The owner has switched off access to their health data. Ask them to turn it back on from their health page.", true);
  }
  const sharing = await getSharing(ctx);
  const tool = availableTools(sharing).find((t) => t.name === name);
  if (!tool) {
    await log(false, "Tool not available");
    return toolText(`The tool "${name}" does not exist or the owner is not sharing that data.`, true);
  }
  try {
    const data = await tool.run(ctx, args, sharing);
    await log(true);
    const empty = Array.isArray(data) && data.length === 0;
    return toolText(empty ? "No data recorded for this period." : JSON.stringify(data));
  } catch (error) {
    // Only messages written for the caller are passed on; anything else stays in the server log.
    const message = error instanceof OuraError ? error.message : "The request failed unexpectedly. Try again.";
    if (!(error instanceof OuraError)) console.error("MCP tool failed", name, error);
    await log(false, message);
    return toolText(message, true);
  }
};

const handleMessage = async (ctx: Ctx, grant: Grant, message: RpcMessage): Promise<object | null> => {
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return rpcError(message.id, -32600, "Invalid JSON-RPC request");
  }
  const params = message.params && typeof message.params === "object" ? (message.params as Record<string, unknown>) : {};
  // Notifications carry no id and get no response.
  if (message.id === undefined) return null;

  switch (message.method) {
    case "initialize": {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return result(message.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "oura-health", title: "Oura health data", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return result(message.id, {});
    case "tools/list": {
      const tools = (await isMcpEnabled(ctx)) ? availableTools(await getSharing(ctx)) : [];
      return result(message.id, {
        tools: tools.map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        })),
      });
    }
    case "tools/call":
      return result(message.id, await callTool(ctx, grant, params));
    default:
      return rpcError(message.id, -32601, `Method not found: ${message.method}`);
  }
};

export const handleMcp = async (ctx: Ctx, req: Req, resourcePath: string): Promise<Res> => {
  if (req.method === "OPTIONS") return empty(204, CORS);
  const grant = await authenticate(ctx, req);
  if (!grant) return unauthorized(req, resourcePath);
  // No server-initiated stream and no sessions: only POST is meaningful.
  if (req.method !== "POST") return empty(405, { ...CORS, allow: "POST, OPTIONS" });

  const body = req.body;
  if (body === undefined || body === null || typeof body !== "object") {
    return json(400, rpcError(null, -32700, "Parse error"), CORS);
  }
  if (Array.isArray(body)) {
    const responses = (await Promise.all(body.map((m) => handleMessage(ctx, grant, m as RpcMessage)))).filter(Boolean);
    return responses.length ? json(200, responses, CORS) : empty(202, CORS);
  }
  const response = await handleMessage(ctx, grant, body as RpcMessage);
  return response ? json(200, response, CORS) : empty(202, CORS);
};
