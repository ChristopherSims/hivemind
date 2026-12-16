/**
 * Hivemind OpenCode V2 server plugin (thin transport only).
 *
 * Install as a plugin directory under `.opencode/plugins/hivemind/` (or the
 * global `~/.config/opencode/plugins/hivemind/`) with `bridge.ts` beside this
 * file, or declare the directory in `opencode.json(c)` `plugins`.
 * Set HIVEMIND_CONFIG to a private JSON configuration and HIVEMIND_PYTHON to the
 * venv Python before starting OpenCode.
 *
 * Hooks used (OpenCode V2 plugin API, verified against
 * https://opencode.ai/docs/build/plugins/server and the V1 migration guide on
 * 2026-12-16):
 * - `ctx.session.hook("prompt", ...)` emits one session_start envelope per
 *   session id before the first tool call.
 * - `ctx.tool.hook("execute.before", ...)` forwards the pending tool call; any
 *   denial, timeout, spawn error or invalid bridge reply throws an Error, which
 *   is the documented V2 way to reject a tool call.
 * - `ctx.tool.hook("execute.after", ...)` forwards observational completion.
 *
 * No policy logic lives here. The plugin never rewrites tool input.
 */
import {Plugin} from "@opencode/plugin";
import {DENIED_MESSAGE, runHookBridge} from "./bridge.ts";

type AnyRecord = Record<string, any>;

function sessionOf(event: AnyRecord): string {
  const id = event?.sessionID ?? event?.sessionId ?? event?.session_id;
  return typeof id === "string" && id ? id : "default";
}

function callIdOf(event: AnyRecord): string | undefined {
  const id = event?.callID ?? event?.callId ?? event?.toolCallId ?? event?.id;
  return typeof id === "string" && id ? id : undefined;
}

export default Plugin.define({
  id: "hivemind",
  async setup(ctx: any) {
    const config = process.env.HIVEMIND_CONFIG;
    const python = process.env.HIVEMIND_PYTHON;
    if (!config || !python) throw new Error("Set HIVEMIND_CONFIG and HIVEMIND_PYTHON");
    const location = ctx?.location?.directory;
    const cwd = typeof location === "string" && location ? location : process.cwd();
    const call = (payload: unknown) => runHookBridge(python, config, payload);
    const started = new Set<string>();

    await ctx.session.hook("prompt", async (event: AnyRecord) => {
      const sessionID = sessionOf(event);
      if (started.has(sessionID)) return;
      started.add(sessionID);
      try {
        await call({
          type: "session.start",
          sessionID,
          session_id: sessionID,
          cwd,
        });
      } catch {
        // Observation only; tool calls remain fail closed.
      }
    });

    await ctx.tool.hook("execute.before", async (event: AnyRecord) => {
      const sessionID = sessionOf(event);
      const callID = callIdOf(event);
      const args = event?.input ?? event?.args;
      const payload: AnyRecord = {
        ...event,
        type: "tool.execute.before",
        tool: event?.tool,
        args,
        input: args,
        sessionID,
        session_id: sessionID,
        cwd,
      };
      if (callID !== undefined) {
        payload.callID = callID;
        payload.toolCallId = callID;
      }
      try {
        await call(payload);
      } catch {
        throw new Error(DENIED_MESSAGE);
      }
    });

    await ctx.tool.hook("execute.after", async (event: AnyRecord) => {
      const sessionID = sessionOf(event);
      const callID = callIdOf(event);
      const args = event?.input ?? event?.args;
      const payload: AnyRecord = {
        ...event,
        type: "tool.execute.after",
        tool: event?.tool,
        args,
        input: args,
        sessionID,
        session_id: sessionID,
        cwd,
      };
      if (callID !== undefined) {
        payload.callID = callID;
        payload.toolCallId = callID;
      }
      if (typeof event?.isError === "boolean") payload.isError = event.isError;
      try {
        await call(payload);
      } catch {
        // Observation only; never alter the tool result.
      }
    });
  },
});
