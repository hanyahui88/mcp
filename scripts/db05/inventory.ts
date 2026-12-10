#!/usr/bin/env node
/**
 * DB-05 离线快照盘点工具。
 *
 * 安全边界：
 * - 只读取显式指定的快照目录，不扫描默认运行目录或自动发现宿主机路径。
 * - 不跟随符号链接，不移动、复制、重命名或删除源文件。
 * - 不输出文件名或原始路径；文件定位符仅输出 SHA-256。
 * - 凭证只做 lstat 元数据检查，绝不读取 Token 内容，也不输出文件大小/摘要。
 * - 报告只能写到快照目录之外，且默认拒绝覆盖已有报告。
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface SnapshotFileRecord {
  sourceLocatorHash: string;
  sizeBytes: number;
  checksumSha256: string;
  extension: string;
  classification: "unmapped_file";
}

export interface CredentialMetadata {
  present: boolean;
  fileType: "regular" | "other" | "missing";
  mode?: string;
  uid?: number;
  gid?: number;
  modifiedAt?: string;
}

export interface SnapshotInventoryReport {
  schemaVersion: 1;
  generatedAt: string;
  summary: {
    filesScanned: number;
    directoriesScanned: number;
    symlinksSkipped: number;
    unreadableFiles: number;
    totalBytes: number;
    truncated: boolean;
    extensions: Record<string, number>;
  };
  files: SnapshotFileRecord[];
  credentialMetadata?: CredentialMetadata;
}

export interface InventoryOptions {
  snapshotDirectory: string;
  credentialsDirectory?: string;
  limit?: number;
}

const sha256 = (value: string | Buffer): string =>
  createHash("sha256").update(value).digest("hex");

const isInside = (parent: string, candidate: string): boolean => {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

async function hashRegularFile(filePath: string): Promise<{ sizeBytes: number; checksumSha256: string }> {
  // O_NOFOLLOW 防止 lstat 与 open 之间文件被替换成符号链接。
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("not a regular file");
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    return { sizeBytes: info.size, checksumSha256: hash.digest("hex") };
  } finally {
    await handle.close();
  }
}

async function inspectCredentialDirectory(directory: string): Promise<CredentialMetadata> {
  const tokenPath = path.join(directory, "warehouse-token");
  try {
    const info = await lstat(tokenPath);
    return {
      present: true,
      fileType: info.isFile() ? "regular" : "other",
      mode: (info.mode & 0o777).toString(8).padStart(4, "0"),
      uid: info.uid,
      gid: info.gid,
      modifiedAt: info.mtime.toISOString()
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { present: false, fileType: "missing" };
    }
    throw error;
  }
}

export async function inventorySnapshot(options: InventoryOptions): Promise<SnapshotInventoryReport> {
  const snapshotRoot = path.resolve(options.snapshotDirectory);
  const rootInfo = await lstat(snapshotRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error("snapshot directory must be a real directory");
  }
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) {
    throw new Error("limit must be a positive safe integer");
  }

  const report: SnapshotInventoryReport = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    summary: {
      filesScanned: 0,
      directoriesScanned: 0,
      symlinksSkipped: 0,
      unreadableFiles: 0,
      totalBytes: 0,
      truncated: false,
      extensions: {}
    },
    files: []
  };

  const walk = async (directory: string, relativeDirectory: string): Promise<void> => {
    if (report.summary.truncated) return;
    const dir = await opendir(directory);
    const entries = [];
    for await (const entry of dir) entries.push(entry);
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (report.summary.truncated) return;
      const absolutePath = path.join(directory, entry.name);
      const relativePath = path.posix.join(relativeDirectory, entry.name);
      let info;
      try {
        info = await lstat(absolutePath);
      } catch {
        report.summary.unreadableFiles++;
        continue;
      }

      if (info.isSymbolicLink()) {
        report.summary.symlinksSkipped++;
        continue;
      }
      if (info.isDirectory()) {
        report.summary.directoriesScanned++;
        await walk(absolutePath, relativePath);
        continue;
      }
      if (!info.isFile()) continue;
      if (options.limit !== undefined && report.summary.filesScanned >= options.limit) {
        report.summary.truncated = true;
        return;
      }

      try {
        const digest = await hashRegularFile(absolutePath);
        const extension = path.extname(entry.name).toLowerCase() || "[no-extension]";
        report.summary.filesScanned++;
        report.summary.totalBytes += digest.sizeBytes;
        report.summary.extensions[extension] = (report.summary.extensions[extension] ?? 0) + 1;
        report.files.push({
          sourceLocatorHash: sha256(relativePath),
          sizeBytes: digest.sizeBytes,
          checksumSha256: digest.checksumSha256,
          extension,
          classification: "unmapped_file"
        });
      } catch {
        report.summary.unreadableFiles++;
      }
    }
  };

  await walk(snapshotRoot, "");

  if (options.credentialsDirectory) {
    report.credentialMetadata = await inspectCredentialDirectory(path.resolve(options.credentialsDirectory));
  }
  return report;
}

export async function writeInventoryReport(
  report: SnapshotInventoryReport,
  outputPath: string,
  snapshotDirectory: string
): Promise<void> {
  const destination = path.resolve(outputPath);
  const root = path.resolve(snapshotDirectory);
  if (isInside(root, destination)) {
    throw new Error("inventory report must be written outside the source snapshot");
  }
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}

function parseArguments(argv: string[]): { snapshotDirectory: string; credentialsDirectory?: string; outputPath: string; limit?: number } {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i];
    if (!["--snapshot-dir", "--credentials-dir", "--output", "--limit"].includes(argument)) {
      throw new Error("unknown argument: " + argument);
    }
    const value = argv[++i];
    if (!value || value.startsWith("--")) throw new Error("missing value for " + argument);
    values.set(argument, value);
  }
  const snapshotDirectory = values.get("--snapshot-dir");
  const outputPath = values.get("--output");
  if (!snapshotDirectory || !outputPath) {
    throw new Error("usage: --snapshot-dir <read-only-snapshot> --output <report.json> [--credentials-dir <dir>] [--limit <count>]");
  }
  const rawLimit = values.get("--limit");
  const limit = rawLimit === undefined ? undefined : Number(rawLimit);
  if (rawLimit !== undefined && (!Number.isSafeInteger(limit) || (limit ?? 0) < 1)) {
    throw new Error("--limit must be a positive integer");
  }
  return { snapshotDirectory, credentialsDirectory: values.get("--credentials-dir"), outputPath, limit };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = parseArguments(process.argv.slice(2));
    const report = await inventorySnapshot(args);
    await writeInventoryReport(report, args.outputPath, args.snapshotDirectory);
    process.stdout.write(JSON.stringify({ reportWritten: true, ...report.summary }) + "\n");
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : "inventory failed") + "\n");
    process.exitCode = 1;
  }
}
