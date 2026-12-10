import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// 在动态导入配置模块前指定独立临时目录，避免测试触碰用户真实上传目录。
const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "mcp-upload-test-"));
process.env.UPLOAD_STORAGE_DIRECTORY = temporaryDirectory;

const { FileStorage } = await import("../apps/mcp-server/dist/file-storage.js");
const storage = new FileStorage();

try {
  await storage.initialize();

  // ZIP、任意二进制文件均不应再被上传层的扩展名/文件签名白名单拦截。
  for (const [name, bytes] of [
    ["archive.zip", Buffer.from("not required to be a valid zip in the upload layer")],
    ["payload.bin", Buffer.from([0x00, 0x01, 0xff, 0x7f])],
    ["spreadsheet.xlsx", Buffer.from("signature validation belongs to the business backend")]
  ]) {
    const uploaded = await storage.store(name, bytes);
    const restored = await storage.get(uploaded.fileId);
    assert.equal(restored.file.originalName, name);
    assert.deepEqual(restored.bytes, bytes);
  }

  await assert.rejects(() => storage.store("empty.zip", Buffer.alloc(0)), /不能为空/);
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
