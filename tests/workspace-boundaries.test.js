import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
const root = new URL("../", import.meta.url);
const json = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));
test("declares all Bun Workspace boundaries", async () => {
 const manifest=await json("package.json");
 assert.deepEqual(manifest.workspaces,["apps/*","packages/*","workers"]);
 const [web,mcp,core,contracts,config,workers]=await Promise.all(["apps/web/package.json","apps/mcp-server/package.json","packages/core/package.json","packages/contracts/package.json","packages/config/package.json","workers/package.json"].map(json));
 assert.deepEqual([web.name,mcp.name,core.name,contracts.name,config.name,workers.name],["@mcp/web","@mcp/mcp-server","@mcp/core","@mcp/contracts","@mcp/config","@mcp/workers"]);
 assert.ok(web.dependencies.next); assert.ok(mcp.dependencies.express);
});
test("keeps framework dependencies out of shared core packages", async () => {
 const manifests=await Promise.all(["packages/core/package.json","packages/contracts/package.json","packages/config/package.json"].map(json));
 const forbidden=/^(next|react|express|drizzle-orm|bullmq|ioredis)$/;
 for(const m of manifests) for(const dep of Object.keys(m.dependencies??{})) assert.equal(forbidden.test(dep),false,m.name+" must not depend on "+dep);
});
test("preserves legacy Runtime and root Skills locations", async () => {
 for(const path of ["src/runtime/agent.ts","src/providers/claude.ts","src/skills/runtime.ts","skills/trademark-import/SKILL.md"]) await access(new URL(path,root));
 const entry=await readFile(new URL("apps/mcp-server/src/index.ts",root),"utf8");
 assert.match(entry,/\.\.\/\.\.\/\.\.\/skills/);
});
