// Optional smoke test for the Pi extension transport.
// Run with: node --test adapters/pi/bridge.smoke.test.mjs
// Skips when Node, Python or the dashboard TypeScript package is unavailable.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createRequire} from "node:module";
import {fileURLToPath, pathToFileURL} from "node:url";
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const require = createRequire(import.meta.url);

function findToolchain() {
  let ts;
  try {
    ts = require(path.join(repo, "dashboard/node_modules/typescript"));
  } catch {
    return null;
  }
  const python = process.env.HIVEMIND_TEST_PYTHON || "python";
  const probe = spawnSync(python, ["--version"], {encoding: "utf8"});
  if (probe.status !== 0) return null;
  return {ts, python};
}

test("pi extension forwards events and fails closed on bridge denial", async (t) => {
  const toolchain = findToolchain();
  if (!toolchain) {
    t.skip("Node, Python or dashboard TypeScript unavailable");
    return;
  }
  const {ts, python} = toolchain;
  const scratch = mkdtempSync(path.join(tmpdir(), "hivemind-pi-smoke-"));
  const originalCwd = process.cwd();
  const priorEnv = {
    HIVEMIND_CONFIG: process.env.HIVEMIND_CONFIG,
    HIVEMIND_PYTHON: process.env.HIVEMIND_PYTHON,
    PYTHONPATH: process.env.PYTHONPATH,
    FAKE_CAPTURE: process.env.FAKE_CAPTURE,
    FAKE_MODE: process.env.FAKE_MODE,
  };
  try {
    const fakeModule = path.join(scratch, "hivemind");
    mkdirSync(fakeModule);
    writeFileSync(path.join(fakeModule, "__init__.py"), "");
    writeFileSync(path.join(fakeModule, "hooks.py"), [
      "import json, os, sys, time",
      "payload = json.load(sys.stdin)",
      "capture = os.environ.get('FAKE_CAPTURE')",
      "if capture:",
      "    with open(capture, 'w', encoding='utf-8') as handle: json.dump(payload, handle)",
      "mode = os.environ.get('FAKE_MODE', 'allow')",
      "if mode == 'deny':",
      "    print('denied', file=sys.stderr)",
      "    sys.exit(2)",
      "if mode == 'garbage':",
      "    print('not json')",
      "    sys.exit(0)",
      "if mode == 'sleep':",
      "    time.sleep(5)",
      "print(json.dumps({'additionalContext': 'bridge-context'}))",
      "",
    ].join("\n"));
    const configPath = path.join(scratch, "config.json");
    writeFileSync(configPath, "{}");
    const capturePath = path.join(scratch, "capture.json");

    const source = readFileSync(path.join(here, "hivemind.ts"), "utf8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022},
    });
    const modulePath = path.join(scratch, "hivemind.mjs");
    writeFileSync(modulePath, transpiled.outputText);
    const ext = await import(pathToFileURL(modulePath).href);

    process.env.HIVEMIND_CONFIG = configPath;
    process.env.HIVEMIND_PYTHON = python;
    process.env.PYTHONPATH = fakeModule + (priorEnv.PYTHONPATH ? path.delimiter + priorEnv.PYTHONPATH : "");
    process.env.FAKE_CAPTURE = capturePath;
    // Run the extension from the scratch directory so `hivemind` resolves to the
    // fake package there, not the repository package.
    process.chdir(scratch);

    const handlers = new Map();
    const fakePi = {
      on(event, handler) { handlers.set(event, handler); },
      registerCommand() {},
    };
    await ext.default(fakePi);
    const ctx = {cwd: "/workspace/demo", sessionManager: {getSessionId: () => "pi-session-1"}};

    process.env.FAKE_MODE = "allow";
    await handlers.get("session_start")({reason: "startup"}, ctx);
    const allowed = await handlers.get("tool_call")(
      {toolName: "edit", toolCallId: "call-1", input: {path: "src/header/index.ts"}}, ctx);
    assert.equal(allowed, undefined);
    const captured = JSON.parse(readFileSync(capturePath, "utf8"));
    assert.equal(captured.type, "tool_call");
    assert.equal(captured.session_id, "pi-session-1");
    assert.equal(captured.cwd, "/workspace/demo");
    assert.equal(captured.toolName, "edit");
    assert.equal(captured.toolCallId, "call-1");
    assert.equal(captured.input.path, "src/header/index.ts");

    process.env.FAKE_MODE = "deny";
    const denied = await handlers.get("tool_call")(
      {toolName: "bash", toolCallId: "call-2", input: {command: "npm test"}}, ctx);
    assert.equal(denied.block, true);
    assert.equal(typeof denied.reason, "string");
    assert.ok(denied.reason.length > 0);

    process.env.FAKE_MODE = "garbage";
    const garbage = await handlers.get("tool_call")(
      {toolName: "edit", toolCallId: "call-3", input: {path: "a.ts"}}, ctx);
    assert.equal(garbage.block, true);

    // tool_result failures are observational and never throw.
    process.env.FAKE_MODE = "deny";
    await handlers.get("tool_result")(
      {toolName: "edit", toolCallId: "call-1", isError: false, input: {path: "src/header/index.ts"}}, ctx);
  } finally {
    process.chdir(originalCwd);
    for (const [key, value] of Object.entries(priorEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(scratch, {recursive: true, force: true, maxRetries: 8, retryDelay: 150});
  }
});
