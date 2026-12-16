/**
 * DeepSeek Harness native Cordis plugin template (thin transport only).
 *
 * DeepSeek Harness is a developer preview. VERIFY the hook argument fields and
 * packaging against the pinned @deepseek-ai/dsh version before relying on it.
 *
 * Intercepts `tools/pre-execute` and denies on any bridge denial, timeout, spawn
 * error or invalid output. Observes `tools/result` without altering results.
 * Set HIVEMIND_CONFIG and HIVEMIND_PYTHON in the harness process environment.
 * No policy logic lives here.
 */
import {spawn} from "node:child_process";

export const name = "hivemind";

type BridgeReply = {additionalContext?: string; block?: boolean; kind?: string; reason?: string};

const DENIED = "Hivemind blocked this operation. Read the current assignment and obtain a valid work claim.";
const BRIDGE_TIMEOUT_MS = 20000;

function bridge(
  python: string,
  config: string,
  payload: unknown,
  timeoutMs: number = BRIDGE_TIMEOUT_MS,
): Promise<BridgeReply> {
  return new Promise<BridgeReply>((resolve, reject) => {
    const child = spawn(python, ["-m", "hivemind.hooks", "--config", config], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      if (output.length < 8192) output += chunk.toString();
    });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Hivemind validation timed out"));
    }, timeoutMs);
    child.on("error", () => {
      clearTimeout(timeout);
      reject(new Error("Hivemind bridge failed"));
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timeout);
      if (code !== 0) {
        reject(new Error("Hivemind denied the operation."));
        return;
      }
      try {
        resolve(output.trim() ? JSON.parse(output) as BridgeReply : {});
      } catch {
        reject(new Error("Invalid Hivemind bridge output"));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

function describeExecution(exec: any): Record<string, unknown> {
  const tool = exec?.tool;
  const toolName =
    typeof tool === "string" ? tool : tool?.name ?? exec?.toolName ?? exec?.name ?? "";
  const sessionId = exec?.sessionID ?? exec?.sessionId ?? exec?.session_id ?? "default";
  const callId = exec?.callID ?? exec?.callId ?? exec?.id;
  return {
    type: "tools/pre-execute",
    session_id: sessionId,
    cwd: process.cwd(),
    tool_name: toolName,
    tool_input: exec?.input ?? exec?.args ?? exec?.arguments ?? {},
    ...(typeof callId === "string" && callId ? {toolCallId: callId, call_id: callId} : {}),
  };
}

export function apply(ctx: any): void {
  const config = process.env.HIVEMIND_CONFIG;
  const python = process.env.HIVEMIND_PYTHON;
  if (!config || !python) throw new Error("Set HIVEMIND_CONFIG and HIVEMIND_PYTHON");

  ctx.on("tools/pre-execute", async (exec: any, next: () => Promise<unknown>) => {
    try {
      const reply = await bridge(python, config, describeExecution(exec));
      if (reply.kind === "deny" || reply.block === true) {
        const reason = typeof reply.reason === "string" && reply.reason ? reply.reason : DENIED;
        return {kind: "deny", reason};
      }
    } catch {
      return {kind: "deny", reason: DENIED};
    }
    return next();
  });

  // Observational only; VERIFY listener signature for the pinned version.
  ctx.on("tools/result", async (exec: any) => {
    try {
      await bridge(python, config, {...describeExecution(exec), type: "tools/result"});
    } catch {
      // Never alter the immutable final outcome.
    }
  });
}
