/**
 * 商标仓库 Token 的本机文件存储。
 *
 * 安全边界：文件权限 0600、目录权限 0700，仅适用于本机单用户开发场景；
 * 这不是静态加密。不要把该目录挂载到 Git、公共卷或多人共享目录。
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

export class TokenStorage {
  private readonly tokenPath = path.join(config.auth.credentialsDirectory, "warehouse-token");

  async initialize(): Promise<void> {
    await mkdir(config.auth.credentialsDirectory, { recursive: true, mode: 0o700 });
  }

  async getToken(): Promise<string | null> {
    try {
      const token = (await readFile(this.tokenPath, "utf8")).trim();
      return token || null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async hasToken(): Promise<boolean> {
    return (await this.getToken()) !== null;
  }

  async setToken(token: string): Promise<void> {
    await this.initialize();
    // 使用临时文件 + rename，避免进程中断时留下半截凭证。
    const temporaryPath = this.tokenPath + "." + process.pid + ".tmp";
    await writeFile(temporaryPath, token, { encoding: "utf8", mode: 0o600, flag: "w" });
    await rm(this.tokenPath, { force: true });
    const { rename, chmod } = await import("node:fs/promises");
    await rename(temporaryPath, this.tokenPath);
    await chmod(this.tokenPath, 0o600);
  }

  async clear(): Promise<void> {
    await rm(this.tokenPath, { force: true });
  }
}

export const tokenStorage = new TokenStorage();
