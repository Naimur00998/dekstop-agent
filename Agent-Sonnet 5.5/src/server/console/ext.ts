import { logActivity } from "./memory";
import { executeTool, resultForModel, type ToolResult } from "./tools";

/** Shared by /api/ext/call and /api/mcp. Every call is logged (tool + redacted args). */
export async function callExternal(tool: string, args: Record<string, unknown>, waitSec?: number): Promise<ToolResult> {
  const wait = Math.max(1, Math.min(300, waitSec ?? 120)) * 1000;
  const r = await executeTool(tool, args, { source: "api", scope: "api", vision: true, approvalWaitMs: wait });
  logActivity({ source: "api", tool, args, result: { ok: r.ok, error: r.error }, ms: r.ms, ok: r.ok });
  return r;
}

export function mcpContent(r: ToolResult): { content: unknown[]; isError: boolean } {
  const content: unknown[] = [{ type: "text", text: resultForModel(r) }];
  if (r.image) content.push({ type: "image", data: r.image.base64, mimeType: r.image.mime });
  return { content, isError: !r.ok };
}
