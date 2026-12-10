import assert from "node:assert/strict";
import test from "node:test";
import { applyWatchEvent, consumeEvents } from "./src/events.js";

test("sse frames become snapshot and route updates", () => {
  let seen = null;
  const rest = consumeEvents("event: snapshot\ndata: {\"time\":\"t\",\"routes\":{\"active\":1,\"items\":[{\"id\":\"a\"}]}}\n\n", (type, data) => {
    seen = applyWatchEvent(seen, type, data);
  });
  assert.equal(rest, "");
  assert.equal(seen.routes.active, 1);
  const next = applyWatchEvent(seen, "route", { route: { id: "a", phase: "done" }, removed: true, active: 0 });
  assert.equal(next.routes.items.length, 0);
  assert.equal(next.routeLog.length, 1);
  const withRow = applyWatchEvent(next, "usage", { requests: { rows: [{ id: "row-1", input: 3 }], deleted: [], gap: false, live: true } });
  assert.equal(withRow.usage.requests.rows[0].input, 3);
});