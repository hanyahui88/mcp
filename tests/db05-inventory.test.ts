import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { inventorySnapshot, writeInventoryReport } from "../scripts/db05/inventory.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

test("DB-05 snapshot inventory is read-only, deterministic and omits source filenames", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "db05-inventory-"));
  const snapshot = path.join(root, "snapshot");
  const output = path.join(root, "report.json");
  try {
    await mkdir(path.join(snapshot, "nested"), { recursive: true });
    await writeFile(path.join(snapshot, "nested", "private-client.xlsx"), "fixture-content");
    await writeFile(path.join(snapshot, "empty-name"), "");
    await symlink(path.join(snapshot, "nested", "private-client.xlsx"), path.join(snapshot, "linked.xlsx"));

    const before = await readFile(path.join(snapshot, "nested", "private-client.xlsx"));
    const report = await inventorySnapshot({ snapshotDirectory: snapshot });

    assert.equal(report.summary.filesScanned, 2);
    assert.equal(report.summary.directoriesScanned, 1);
    assert.equal(report.summary.symlinksSkipped, 1);
    assert.equal(report.summary.totalBytes, Buffer.byteLength("fixture-content"));
    assert.equal(report.files[0].sourceLocatorHash, digest("empty-name"));
    assert.equal(report.files[1].sourceLocatorHash, digest("nested/private-client.xlsx"));
    assert.equal(report.files[1].checksumSha256, digest("fixture-content"));
    assert.equal(JSON.stringify(report).includes("private-client.xlsx"), false);

    await writeInventoryReport(report, output, snapshot);
    assert.equal((await readFile(path.join(snapshot, "nested", "private-client.xlsx"))).toString(), before.toString());
    await assert.rejects(writeInventoryReport(report, path.join(snapshot, "report.json"), snapshot));
    await assert.rejects(writeInventoryReport(report, output, snapshot));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("DB-05 limit marks the inventory incomplete and never follows symlinks", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "db05-limit-"));
  const snapshot = path.join(root, "snapshot");
  try {
    await mkdir(snapshot);
    await writeFile(path.join(snapshot, "a.txt"), "a");
    await writeFile(path.join(snapshot, "b.txt"), "b");
    const report = await inventorySnapshot({ snapshotDirectory: snapshot, limit: 1 });
    assert.equal(report.summary.filesScanned, 1);
    assert.equal(report.summary.truncated, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("DB-05 credential inspection reads metadata only and never reports token size or content", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "db05-credentials-"));
  const snapshot = path.join(root, "snapshot");
  const credentials = path.join(root, "credentials");
  try {
    await mkdir(snapshot);
    await mkdir(credentials);
    await writeFile(path.join(credentials, "warehouse-token"), "DO-NOT-READ-OR-REPORT-THIS");
    const report = await inventorySnapshot({ snapshotDirectory: snapshot, credentialsDirectory: credentials });
    assert.equal(report.credentialMetadata?.present, true);
    assert.equal(report.credentialMetadata?.fileType, "regular");
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes("DO-NOT-READ-OR-REPORT-THIS"), false);
    assert.equal("sizeBytes" in (report.credentialMetadata ?? {}), false);
    assert.equal("checksumSha256" in (report.credentialMetadata ?? {}), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
