import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

const forbiddenImports = [
  /from\s+["'](?:next|express|bullmq|drizzle-orm|postgres|pg|ioredis|redis)(?:\/[^"']*)?["']/,
  /from\s+["']@modelcontextprotocol\//,
  /from\s+["']@(?:aws-sdk|opentelemetry)\//
];

async function collectTypeScriptFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await collectTypeScriptFiles(absolute));
    else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(absolute);
  }
  return files;
}

test("BE-01 domain core has no framework or infrastructure imports", async () => {
  const sourceDirectory = path.resolve("packages/core/src");
  const files = await collectTypeScriptFiles(sourceDirectory);
  assert.ok(files.length > 0, "core package must contain domain source files");
  for (const file of files) {
    const source = await readFile(file, "utf8");
    for (const pattern of forbiddenImports) {
      assert.equal(pattern.test(source), false, `${path.relative(process.cwd(), file)} violates the core dependency boundary`);
    }
  }
});
