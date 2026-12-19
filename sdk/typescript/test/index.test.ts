import test from "node:test";
import assert from "node:assert/strict";
import {Hivemind} from "../src/index.ts";

type Call = {url: string; method: string; headers: Record<string, string>; body?: string};

function stubFetch(calls: Call[]) {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({url: String(url), method: String(init?.method), headers,
                body: init?.body === undefined ? undefined : String(init.body)});
    return new Response(JSON.stringify({protocol: "hivemind", protocol_version: "0.1.0",
      data: {ok: true}}), {status: 200, headers: {"content-type": "application/json"}});
  }) as typeof fetch;
}

test("workfloor messages read and write use canonical routes and idempotency keys", async () => {
  const calls: Call[] = [];
  stubFetch(calls);
  const client = new Hivemind("http://127.0.0.1:8765", "fixture-token");
  await client.workfloorMessages("project-1", {limit: 10, after: 7});
  await client.sendWorkfloorMessage("project-1", {text: "hello"}, "key-1");
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url,
    "http://127.0.0.1:8765/v1/projects/project-1/workfloor-messages?limit=10&after=7");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].headers["Idempotency-Key"], "key-1");
  assert.equal(calls[1].body, JSON.stringify({text: "hello"}));
});

test("timer and telemetry facades cover the newer coordination surfaces", async () => {
  const calls: Call[] = [];
  stubFetch(calls);
  const client = new Hivemind("http://127.0.0.1:8765", "fixture-token");
  await client.createTimer("project-1", {title: "t"}, "timer-key");
  await client.fireTimer("timer-1", {}, "fire-key");
  await client.exportTelemetry("project-1", "export-key");
  assert.equal(calls[0].url, "http://127.0.0.1:8765/v1/projects/project-1/timers");
  assert.equal(calls[0].headers["Idempotency-Key"], "timer-key");
  assert.equal(calls[1].url, "http://127.0.0.1:8765/v1/timers/timer-1:fire");
  assert.equal(calls[2].url, "http://127.0.0.1:8765/v1/projects/project-1/telemetry:export");
  assert.equal(calls[2].headers["Idempotency-Key"], "export-key");
});

test("decisions use versioned references, pagination and caller keys", async () => {
  const calls: Call[] = [];
  stubFetch(calls);
  const client = new Hivemind("http://127.0.0.1:8765", "fixture-token");
  await client.configureDecisions("project-1", {revision: 4, profile: "tamev", mode: "shadow",
    strategies: {complexity: ""}}, "prefs");
  await client.evaluateDecision("project-1", {strategy: "complexity",
    source: {id: "task-1", kind: "task", revision: 3}}, "pick");
  await client.decisionHistory("project-1", 14);
  assert.equal(JSON.parse(calls[0].body!).expected_revision, 4);
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[1].headers["Idempotency-Key"], "pick");
  assert.equal(calls[1].url, "http://127.0.0.1:8765/v1/projects/project-1/decisions:evaluate");
  assert.equal(calls[2].url, "http://127.0.0.1:8765/v1/projects/project-1/decisions?before=14");
});
