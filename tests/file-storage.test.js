import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const directory = await mkdtemp(path.join(os.tmpdir(), "trademark-mcp-test-"));
process.env.UPLOAD_STORAGE_DIRECTORY = directory;
process.env.UPLOAD_MAX_FILE_SIZE_BYTES = "1024";
process.env.UPLOAD_FILE_TTL_MS = "60000";
process.env.UPLOAD_CLEANUP_INTERVAL_MS = "60000";

const { FileStorage } = await import("../dist/file-storage.js");
const storage = new FileStorage();

test("stores a valid xlsx and retrieves it by fileId", async () => {
  await storage.initialize();
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02, 0x03]);
  const uploaded = await storage.store("trademarks.xlsx", bytes);

  assert.ok(uploaded.fileId);
  assert.equal(uploaded.fileName, "trademarks.xlsx");
  assert.equal(uploaded.sizeBytes, bytes.length);

  const stored = await storage.get(uploaded.fileId);
  assert.equal(stored.file.originalName, "trademarks.xlsx");
  assert.deepEqual(stored.bytes, bytes);
});

test("rejects unsupported extensions and invalid signatures", async () => {
  await assert.rejects(
    storage.store("trademarks.csv", Buffer.from("not excel")),
    /仅支持/
  );
  await assert.rejects(
    storage.store("broken.xlsx", Buffer.from("not excel")),
    /格式不匹配/
  );
});

test("rejects files larger than configured limit", async () => {
  await assert.rejects(
    storage.store("large.xlsx", Buffer.alloc(1025, 0)),
    /大小超过限制/
  );
});

test.after(async () => {
  await rm(directory, { recursive: true, force: true });
});
