import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { FileStorage } from "../apps/mcp-server/src/file-storage.js";

test("FileStorage.initialize creates the directory without deleting existing files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mcp-file-storage-"));
  const storageDirectory = path.join(root, "uploads");
  const existingFile = path.join(storageDirectory, "previous-upload.xlsx");
  const nestedDirectory = path.join(storageDirectory, "nested");
  const nestedFile = path.join(nestedDirectory, "keep.txt");

  try {
    await mkdir(nestedDirectory, { recursive: true });
    await writeFile(existingFile, Buffer.from("preserve-this-upload"));
    await writeFile(nestedFile, Buffer.from("preserve-nested-content"));

    const storage = new FileStorage(storageDirectory);
    await storage.initialize();
    await storage.initialize();

    assert.equal((await readFile(existingFile)).toString(), "preserve-this-upload");
    assert.equal((await readFile(nestedFile)).toString(), "preserve-nested-content");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("FileStorage.initialize creates a missing storage directory", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mcp-file-storage-"));
  const storageDirectory = path.join(root, "not-created-yet");

  try {
    const storage = new FileStorage(storageDirectory);
    await storage.initialize();
    assert.deepEqual(await import("node:fs/promises").then(({ stat }) => stat(storageDirectory).then((value) => value.isDirectory())), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
