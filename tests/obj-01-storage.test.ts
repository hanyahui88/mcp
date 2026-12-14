import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { S3Client } from "@aws-sdk/client-s3";
import { LocalObjectStorage } from "../packages/storage/src/local-object-storage.js";
import { S3ObjectStorage } from "../packages/storage/src/s3-object-storage.js";
import { OssObjectStorage, type OssClientLike } from "../packages/storage/src/oss-object-storage.js";
import { createObjectStorage, parseStorageConfig } from "../packages/storage/src/factory.js";

const sha = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

test("OBJ-01 local adapter implements put/get/head/delete, metadata and signed URLs", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "obj01-"));
  try {
    const storage = new LocalObjectStorage(directory);
    const body = Buffer.from("hello object");
    const stored = await storage.put({
      key: "tenant/a/file.txt", body, contentType: "text/plain", metadata: { owner: "u1" }
    });
    assert.equal(stored.sizeBytes, body.byteLength);
    assert.equal(stored.checksumSha256, sha(body));
    assert.equal(stored.metadata?.owner, "u1");
    const fetched = await storage.get("tenant/a/file.txt");
    assert.equal(Buffer.from(fetched.body).toString(), "hello object");
    assert.equal((await storage.head("tenant/a/file.txt"))?.contentType, "text/plain");
    const url = await storage.signedDownloadUrl("tenant/a/file.txt", 60);
    assert.match(url, /^local:\/\/tenant%2Fa%2Ffile\.txt\?expires=\d+$/);
    await storage.delete("tenant/a/file.txt");
    assert.equal(await storage.head("tenant/a/file.txt"), null);
    await assert.rejects(new LocalObjectStorage(directory).head("../escape"), /Invalid object key/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("OBJ-01 local multipart uploads are ordered, resumable-safe and abortable", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "obj01-mp-"));
  try {
    const storage = new LocalObjectStorage(directory);
    const multipart = storage.multipart;
    assert.ok(multipart);
    const upload = await multipart.create("big/object.bin", "application/octet-stream");
    const second = await multipart.uploadPart(upload, 2, Buffer.from("world"));
    await multipart.uploadPart(upload, 1, Buffer.from("hello "));
    const object = await multipart.complete(upload, [
      { partNumber: 1, etag: "ignored" }, second
    ]);
    assert.equal(object.sizeBytes, 11);
    assert.equal(Buffer.from((await storage.get("big/object.bin")).body).toString(), "hello world");

    const aborted = await multipart.create("big/aborted.bin", "application/octet-stream");
    await multipart.abort(aborted);
    await assert.rejects(multipart.uploadPart(aborted, 1, Buffer.from("x")), /not found/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("OBJ-01 S3/R2 adapter maps the SDK without leaking vendor types to callers", async () => {
  const objects = new Map<string, { body: Uint8Array; metadata: Record<string, string> }>();
  const fakeClient = {
    send: async (command: { constructor: { name: string }; input?: Record<string, unknown> }) => {
      const input = command.input ?? {};
      const key = String(input.Key ?? "");
      if (command.constructor.name === "PutObjectCommand") {
        objects.set(key, { body: Buffer.from(input.Body as Uint8Array), metadata: input.Metadata as Record<string, string> });
        return {};
      }
      if (command.constructor.name === "HeadObjectCommand") {
        const object = objects.get(key);
        if (!object) throw Object.assign(new Error("not found"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
        return {
          ContentLength: object.body.byteLength, ContentType: "text/plain",
          ETag: '"etag"', LastModified: new Date(), Metadata: object.metadata
        };
      }
      if (command.constructor.name === "GetObjectCommand") {
        const object = objects.get(key);
        if (!object) throw new Error("not found");
        return { Body: { transformToByteArray: async () => object.body } };
      }
      if (command.constructor.name === "DeleteObjectCommand") { objects.delete(key); return {}; }
      if (command.constructor.name === "CreateMultipartUploadCommand") return { UploadId: "upload-1" };
      if (command.constructor.name === "UploadPartCommand") return { ETag: '"part-1"' };
      return {};
    }
  } as unknown as S3Client;
  const storage = new S3ObjectStorage({ client: fakeClient, bucket: "bucket", provider: "r2" });
  const body = Buffer.from("s3 body");
  const stored = await storage.put({ key: "a/b.txt", body, contentType: "text/plain" });
  assert.equal(stored.checksumSha256, sha(body));
  assert.equal(stored.etag, "etag");
  assert.equal(Buffer.from((await storage.get("a/b.txt")).body).toString(), "s3 body");
  assert.equal(await storage.head("missing"), null);
  await storage.delete("a/b.txt");
  assert.equal(await storage.head("a/b.txt"), null);
  const upload = await storage.multipart?.create("big.bin", "application/octet-stream");
  assert.equal(upload?.uploadId, "upload-1");
  const part = await storage.multipart?.uploadPart(upload!, 1, Buffer.from("x"));
  assert.equal(part?.etag, '"part-1"');
});

test("OBJ-01 OSS adapter isolates ali-oss differences behind the same port", async () => {
  const objects = new Map<string, { body: Uint8Array; meta: Record<string, string> }>();
  const fakeClient: OssClientLike = {
    put: async (key, body, options) => { objects.set(key, { body: Buffer.from(body), meta: options.meta ?? {} }); return {}; },
    get: async (key) => ({ content: objects.get(key)?.body ?? Buffer.alloc(0) }),
    delete: async (key) => { objects.delete(key); },
    head: async (key) => {
      const object = objects.get(key);
      if (!object) throw Object.assign(new Error("not found"), { status: 404 });
      return {
        etag: '"oss-etag"', lastModified: new Date().toISOString(),
        res: { headers: { "content-length": String(object.body.byteLength), "content-type": "text/plain" } },
        meta: object.meta
      };
    },
    signatureUrlV4: async (method, expires, request, key) => {
      assert.equal(method, "GET");
      assert.equal(request, undefined);
      return `https://oss.example.test/${key}?method=${method}&expires=${expires}&signature=OSS4`;
    },
    initMultipartUpload: async () => ({ uploadId: "oss-upload" }),
    uploadPart: async () => ({ etag: "oss-part" }),
    completeMultipartUpload: async () => ({}),
    abortMultipartUpload: async () => ({})
  };
  const storage = new OssObjectStorage({ client: fakeClient, bucket: "bucket" });
  const body = Buffer.from("oss body");
  const stored = await storage.put({ key: "a/oss.txt", body, contentType: "text/plain" });
  assert.equal(stored.checksumSha256, sha(body));
  assert.equal(Buffer.from((await storage.get("a/oss.txt")).body).toString(), "oss body");
  assert.equal(await storage.head("missing"), null);
  assert.match(
    await storage.signedDownloadUrl("a/oss.txt", 60),
    /method=GET&expires=60&signature=OSS4$/
  );
  await storage.delete("a/oss.txt");
  assert.equal(await storage.head("a/oss.txt"), null);
});

test("OBJ-01 storage configuration selects a provider without changing business code", () => {
  assert.equal(createObjectStorage(parseStorageConfig({ STORAGE_PROVIDER: "local" })).provider, "local");
  assert.equal(createObjectStorage(parseStorageConfig({
    STORAGE_PROVIDER: "s3", STORAGE_BUCKET: "b", STORAGE_REGION: "us-east-1",
    STORAGE_ACCESS_KEY_ID: "id", STORAGE_ACCESS_KEY_SECRET: "secret"
  })).provider, "s3");
  assert.throws(() => parseStorageConfig({}), /STORAGE_PROVIDER/);
  assert.throws(() => parseStorageConfig({ STORAGE_PROVIDER: "r2", STORAGE_BUCKET: "b",
    STORAGE_REGION: "auto", STORAGE_ACCESS_KEY_ID: "id", STORAGE_ACCESS_KEY_SECRET: "secret" }),
  /STORAGE_ENDPOINT/);
});