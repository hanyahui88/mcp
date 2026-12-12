import assert from "node:assert/strict";
import { test } from "node:test";
import { OutboxDispatcher } from "../workers/src/consumers/outbox-dispatcher.js";

const now = new Date("2026-12-12T04:00:00.000Z");
const tenantId = "00000000-0000-4000-8000-000000000001";
const taskId = "00000000-0000-4000-8000-000000000002";
const eventId = "00000000-0000-4000-8000-000000000003";

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: eventId, tenantId, aggregateType: "task", aggregateId: taskId,
    eventType: "task.queued", payload: { taskId }, attempts: 0,
    availableAt: now, ...overrides
  };
}

function repository(events = [event()]) {
  const state = { claimed: [] as string[], published: [] as string[], failed: [] as unknown[][], dead: [] as unknown[][] };
  return {
    state,
    port: {
      async listReadyTenantIds(_now: Date, _stale: Date, _limit: number) {
        return [...new Set(events.map((item) => item.tenantId as string))].map((id) => ({ tenantId: id }));
      },
      async listReadyForTenant(id: string) { return events.filter((item) => item.tenantId === id); },
      async claim(id: string) {
        if (state.claimed.includes(id)) return [];
        state.claimed.push(id);
        return [{ id }];
      },
      async markPublished(id: string) { state.published.push(id); return [{ id }]; },
      async markFailed(...args: unknown[]) { state.failed.push(args); return [{ id: args[0] }]; },
      async markDead(...args: unknown[]) { state.dead.push(args); return [{ id: args[0] }]; }
    }
  };
}

test("TASK-02 publishes task.queued to task.execute with stable Outbox event jobId", async () => {
  const store = repository();
  const published: unknown[][] = [];
  const dispatcher = new OutboxDispatcher(store.port as never, {
    async publish(...args: unknown[]) { published.push(args); return { jobId: eventId }; }
  } as never, { now: () => now });
  const result = await dispatcher.dispatchOnce();
  assert.deepEqual(result, { published: 1, failed: 0, dead: 0, skipped: 0 });
  assert.deepEqual(published, [["task.execute", { tenantId, taskId }, { jobId: eventId }]]);
  assert.deepEqual(store.state.published, [eventId]);
});

test("BE-09 dispatches openapi.import.queued through BullMQ with bounded transport retries", async () => {
  const store = repository([event({
    aggregateType: "openapi_import", eventType: "openapi.import.queued"
  })]);
  const published: unknown[][] = [];
  const dispatcher = new OutboxDispatcher(store.port as never, {
    async publish(...args: unknown[]) { published.push(args); return { jobId: eventId }; }
  } as never, { now: () => now });
  const result = await dispatcher.dispatchOnce();
  assert.deepEqual(result, { published: 1, failed: 0, dead: 0, skipped: 0 });
  assert.deepEqual(published, [[
    "openapi.import.execute",
    { tenantId, importId: taskId },
    { jobId: eventId, attempts: 5, backoffMs: 5_000 }
  ]]);
  assert.deepEqual(store.state.published, [eventId]);
});

test("TASK-02 retries queue publication failures through Outbox with bounded backoff", async () => {
  const store = repository();
  const dispatcher = new OutboxDispatcher(store.port as never, {
    async publish() { throw new Error("redis unavailable"); }
  } as never, { now: () => now, onError: () => undefined });
  const result = await dispatcher.dispatchOnce();
  assert.equal(result.failed, 1);
  assert.equal(store.state.failed.length, 1);
  const [, failedTenant, message, retryAt, attempts, maxAttempts] = store.state.failed[0] ?? [];
  assert.equal(failedTenant, tenantId);
  assert.equal(message, "queue publish failed");
  assert.equal((retryAt as Date).getTime(), now.getTime() + 1_000);
  assert.equal(attempts, 1);
  assert.equal(maxAttempts, 10);
});

test("TASK-02 marks unknown event types dead instead of silently dropping them", async () => {
  const store = repository([event({ eventType: "unknown.event" })]);
  const dispatcher = new OutboxDispatcher(store.port as never, {
    async publish() { assert.fail("unsupported event must not be published"); }
  } as never, { now: () => now });
  const result = await dispatcher.dispatchOnce();
  assert.equal(result.dead, 1);
  assert.equal(store.state.dead.length, 1);
});

test("TASK-02 marks the queued task failed when Outbox publication reaches the dead-letter limit", async () => {
  const store = repository([event({ attempts: 9 })]);
  let deadEvent: unknown;
  const dispatcher = new OutboxDispatcher(store.port as never, {
    async publish() { throw new Error("redis unavailable"); }
  } as never, {
    now: () => now,
    maxAttempts: 10,
    onError: () => undefined,
    onDeadEvent: async (value) => { deadEvent = value; }
  });
  const result = await dispatcher.dispatchOnce();
  assert.equal(result.dead, 1);
  assert.deepEqual(deadEvent, event({ attempts: 9 }));
  assert.equal(store.state.failed.length, 1);
});

test("TASK-02 dead-letters events whose repeated lease claims exhausted the attempt limit", async () => {
  const store = repository([event({ attempts: 10 })]);
  let deadEvent: unknown;
  const dispatcher = new OutboxDispatcher(store.port as never, {
    async publish() { assert.fail("exhausted Outbox events must not be published again"); }
  } as never, {
    now: () => now,
    maxAttempts: 10,
    onDeadEvent: async (value) => { deadEvent = value; }
  });
  const result = await dispatcher.dispatchOnce();
  assert.equal(result.dead, 1);
  assert.deepEqual(deadEvent, event({ attempts: 10 }));
  assert.deepEqual(store.state.dead, [[eventId, tenantId, "outbox dispatch retry limit reached"]]);
});

test("TASK-02 treats task.cancelled as a terminal database event without queue execution", async () => {
  const store = repository([event({ eventType: "task.cancelled" })]);
  const dispatcher = new OutboxDispatcher(store.port as never, {
    async publish() { assert.fail("cancelled tasks must not be queued"); }
  } as never, { now: () => now });
  const result = await dispatcher.dispatchOnce();
  assert.equal(result.published, 1);
  assert.deepEqual(store.state.published, [eventId]);
});
