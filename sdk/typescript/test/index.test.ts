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

function stubRespond(calls: Call[], data: unknown, status = 200) {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({url: String(url), method: String(init?.method), headers,
                body: init?.body === undefined ? undefined : String(init.body)});
    return new Response(JSON.stringify({protocol: "hivemind", protocol_version: "0.1.0", data}),
      {status, headers: {"content-type": "application/json"}});
  }) as typeof fetch;
}

test("decisions keep unknown confidence and never invent a recommendation", async () => {
  const calls: Call[] = [];
  const result = {
    id: "decision-1", source: {id: "task-1", kind: "task", revision: 3},
    strategy: "complexity", mode: "shadow", profile: "laya-local",
    status: "fallback", confidence: null, ingestion_seq: 9, recommendation: null,
  };
  stubRespond(calls, result);
  const client = new Hivemind("http://127.0.0.1:8765", "fixture-token");
  const fallback = await client.evaluateDecision("project-1", {strategy: "complexity",
    source: {id: "task-1", kind: "task", revision: 3}}, "pick");
  assert.equal(fallback.confidence, null);
  assert.equal(fallback.recommendation, null);
  assert.equal(fallback.status, "fallback");

  stubRespond(calls, {...result, status: "stale"});
  const stale = await client.evaluateDecision("project-1", {strategy: "complexity",
    source: {id: "task-1", kind: "task", revision: 3}}, "pick-2");
  assert.equal(stale.confidence, null);
  assert.equal(stale.recommendation, null);
  assert.equal(stale.status, "stale");
});

test("evaluating twice with the same key sends the same idempotency key", async () => {
  const calls: Call[] = [];
  stubFetch(calls);
  const client = new Hivemind("http://127.0.0.1:8765", "fixture-token");
  const body = {strategy: "agent_routing",
    source: {id: "task-1", kind: "task", revision: 3}};
  await client.evaluateDecision("project-1", body, "same-key");
  await client.evaluateDecision("project-1", body, "same-key");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers["Idempotency-Key"], "same-key");
  assert.equal(calls[1].headers["Idempotency-Key"], "same-key");
  assert.equal(calls[1].url, calls[0].url);
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].body, calls[0].body);
});

test("decision read facades use canonical routes and methods", async () => {
  const calls: Call[] = [];
  stubFetch(calls);
  const client = new Hivemind("http://127.0.0.1:8765", "fixture-token");
  await client.decisionStatus();
  await client.decisionSettings("project-1");
  await client.decision("project-1", "decision/1");
  await client.decisionMetrics("project-1");
  assert.deepEqual(calls.map((call) => call.method), ["GET", "GET", "GET", "GET"]);
  assert.deepEqual(calls.map((call) => call.url), [
    "http://127.0.0.1:8765/v1/decision-engine/status",
    "http://127.0.0.1:8765/v1/projects/project-1/decision-settings",
    "http://127.0.0.1:8765/v1/projects/project-1/decisions/decision%2F1",
    "http://127.0.0.1:8765/v1/projects/project-1/decisions:metrics",
  ]);
  for (const call of calls) assert.equal(call.headers["Idempotency-Key"], undefined);
});

test("decision history builds before and limit query combinations", async () => {
  const calls: Call[] = [];
  stubFetch(calls);
  const client = new Hivemind("http://127.0.0.1:8765", "fixture-token");
  await client.decisionHistory("project-1");
  await client.decisionHistory("project-1", 14);
  await client.decisionHistory("project-1", undefined, 25);
  await client.decisionHistory("project-1", 14, 25);
  assert.deepEqual(calls.map((call) => call.url), [
    "http://127.0.0.1:8765/v1/projects/project-1/decisions",
    "http://127.0.0.1:8765/v1/projects/project-1/decisions?before=14",
    "http://127.0.0.1:8765/v1/projects/project-1/decisions?limit=25",
    "http://127.0.0.1:8765/v1/projects/project-1/decisions?before=14&limit=25",
  ]);
});
