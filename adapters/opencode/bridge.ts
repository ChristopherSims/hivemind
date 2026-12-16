/**
 * Thin Hivemind hook bridge transport shared by the OpenCode V2 plugin.
 * Forwards one native event payload to `python -m hivemind.hooks --config ...`
 * and returns the parsed bridge reply. No policy logic lives here.
 */
import {spawn} from "node:child_process";

export type BridgeResult = {
  additionalContext?: string;
  block?: boolean;
  reason?: string;
};

export const DENIED_MESSAGE =
  "Hivemind blocked this operation. Read the current assignment and obtain a valid work claim.";
const BRIDGE_TIMEOUT_MS = 20000;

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
