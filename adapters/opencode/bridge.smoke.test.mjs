// Optional smoke test for the OpenCode bridge transport.
// Run with: node --test adapters/opencode/bridge.smoke.test.mjs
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

test("opencode bridge forwards payload, returns context and fails closed", async (t) => {
  const toolchain = findToolchain();
  if (!toolchain) {
    t.skip("Node, Python or dashboard TypeScript unavailable");
    return;
  }
  const {ts, python} = toolchain;
  const scratch = mkdtempSync(path.join(tmpdir(), "hivemind-opencode-smoke-"));
  const originalCwd = process.cwd();
  const priorEnv = {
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
    const capturePath = path.join(scratch, "capture.json");

    const source = readFileSync(path.join(here, "bridge.ts"), "utf8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022},
    });
    const modulePath = path.join(scratch, "bridge.mjs");
    writeFileSync(modulePath, transpiled.outputText);
    const bridge = await import(pathToFileURL(modulePath).href);

    process.env.PYTHONPATH = fakeModule + (priorEnv.PYTHONPATH ? path.delimiter + priorEnv.PYTHONPATH : "");
    process.env.FAKE_CAPTURE = capturePath;
    // Run from the scratch directory so `hivemind` resolves to the fake package there.
    process.chdir(scratch);

    const payload = {
      type: "execute.before",
      tool: "edit",
      input: {filePath: "src/header/index.ts"},
      sessionID: "opencode-session-1",
      session_id: "opencode-session-1",
      callID: "call-1",
      cwd: "/workspace/demo",
    };
    process.env.FAKE_MODE = "allow";
    const allowed = await bridge.runHookBridge(python, "unused.json", payload);
    assert.equal(allowed.additionalContext, "bridge-context");
    const captured = JSON.parse(readFileSync(capturePath, "utf8"));
    assert.deepEqual(captured, payload);

    process.env.FAKE_MODE = "deny";
    await assert.rejects(() => bridge.runHookBridge(python, "unused.json", payload));

    process.env.FAKE_MODE = "garbage";
    await assert.rejects(() => bridge.runHookBridge(python, "unused.json", payload));

    process.env.FAKE_MODE = "sleep";
    await assert.rejects(() => bridge.runHookBridge(python, "unused.json", payload, 600));
  } finally {
    process.chdir(originalCwd);
    for (const [key, value] of Object.entries(priorEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(scratch, {recursive: true, force: true, maxRetries: 8, retryDelay: 150});
  }
});
