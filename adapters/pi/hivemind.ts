/**
 * Hivemind thin transport extension for Pi (Earendil).
 *
 * Explicitly loaded with `pi -e <absolute-path>/hivemind.ts` or copied into
 * `~/.pi/agent/extensions/` or `.pi/extensions/` (project extensions load only
 * after project trust). Set HIVEMIND_CONFIG to a private JSON configuration and
 * HIVEMIND_PYTHON to the venv Python.
 *
 * This file is transport only: it forwards native Pi events to
 * `python -m hivemind.hooks --config <config>` and maps any denial, timeout,
 * spawn error or invalid bridge output to Pi's `{block: true, reason}` shape.
 * It contains no policy logic and never approves or rewrites tool input.
 */
import {spawn} from "node:child_process";

type PiContext = {
  cwd?: string;
  sessionManager?: {getSessionId?: () => string | undefined};
};

type PiExtensionAPI = {
  on(event: string, handler: (event: any, ctx: PiContext) => unknown | Promise<unknown>): void;
  registerCommand?: (
    name: string,
    options: {description?: string; handler: (args: string, ctx: any) => unknown},
  ) => void;
};

export type BridgeResult = {
  additionalContext?: string;
  block?: boolean;
  reason?: string;
};

const DENIED = "Hivemind blocked this operation. Read the current assignment and obtain a valid work claim.";
const BRIDGE_TIMEOUT_MS = 20000;

function sessionOf(ctx: PiContext): string {
  const id = ctx.sessionManager?.getSessionId?.();
  return typeof id === "string" && id ? id : "default";
}

export function runHookBridge(
  python: string,
  config: string,
  payload: unknown,
  timeoutMs: number = BRIDGE_TIMEOUT_MS,
): Promise<BridgeResult> {
  return new Promise<BridgeResult>((resolve, reject) => {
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
        reject(new Error("Hivemind denied the operation; inspect assignment and claim."));
        return;
      }
      try {
        resolve(output.trim() ? JSON.parse(output) as BridgeResult : {});
      } catch {
        reject(new Error("Invalid Hivemind bridge output"));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

export default async function hivemind(pi: PiExtensionAPI): Promise<void> {
  const config = process.env.HIVEMIND_CONFIG;
  const python = process.env.HIVEMIND_PYTHON;
  if (!config || !python) throw new Error("Set HIVEMIND_CONFIG and HIVEMIND_PYTHON");

  const call = (payload: unknown) => runHookBridge(python, config, payload);
  const base = (ctx: PiContext) => ({
    session_id: sessionOf(ctx),
    cwd: typeof ctx.cwd === "string" && ctx.cwd ? ctx.cwd : process.cwd(),
  });

  pi.on("session_start", async (event: any, ctx: PiContext) => {
    // Observation only: a bridge failure must not stop the Pi session from starting.
    try {
      await call({...event, type: "session_start", ...base(ctx)});
    } catch {
      // Ignore; tool_call remains fail closed.
    }
  });

  pi.on("tool_call", async (event: any, ctx: PiContext) => {
    try {
      const reply = await call({...event, type: "tool_call", ...base(ctx)});
      if (reply.block === true) {
        const reason = typeof reply.reason === "string" && reply.reason ? reply.reason : DENIED;
        return {block: true, reason};
      }
      return undefined;
    } catch {
      // Any bridge denial, timeout, spawn error or unparsable output blocks the call.
      return {block: true, reason: DENIED};
    }
  });

  pi.on("tool_result", async (event: any, ctx: PiContext) => {
    try {
      await call({...event, type: "tool_result", ...base(ctx)});
    } catch {
      // Observation only; never rewrite or block the result.
    }
  });

  pi.registerCommand?.("hivemind", {
    description: "Show the Hivemind bridge status for this Pi session",
    handler: async (_args: string, ctx: any) => {
      ctx?.ui?.notify?.(
        "Hivemind bridge configured via HIVEMIND_CONFIG. Scoped edits require an active claim.",
        "info",
      );
    },
  });
}
