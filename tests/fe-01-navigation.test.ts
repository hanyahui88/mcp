import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeNavigationKey,
  visibleNavigation
} from "../apps/web/src/modules/authorization/navigation.js";

const keys = (items: ReturnType<typeof visibleNavigation>) => items.map((item) => item.key);

test("FE-01 navigation is filtered by tenant role for experience only", () => {
  assert.deepEqual(keys(visibleNavigation(null)), ["dashboard"]);
  const member = keys(visibleNavigation("member"));
  for (const key of ["dashboard", "tenants", "connections", "providers", "tools", "skills", "tasks", "mcp-clients"]) {
    assert.equal(member.includes(key as never), true, key);
  }
  assert.equal(member.includes("audit" as never), false);
  assert.equal(member.includes("usage" as never), false);
  const admin = keys(visibleNavigation("admin"));
  assert.equal(admin.includes("audit" as never), true);
  assert.equal(admin.includes("usage" as never), true);
  assert.equal(keys(visibleNavigation("owner")).length, 10);
});

test("FE-01 active navigation handles nested routes", () => {
  assert.equal(activeNavigationKey("/dashboard"), "dashboard");
  assert.equal(activeNavigationKey("/tools/123/versions"), "tools");
  assert.equal(activeNavigationKey("/unknown"), undefined);
});