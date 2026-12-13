import path from "node:path";
import type { NextConfig } from "next";

// Web API 复用仓库根目录的 SEC-01 Connector Port Adapter；显式将 monorepo 根设为 Turbopack 边界。
const nextConfig: NextConfig = {
  turbopack: {
    root: path.resolve(process.cwd(), "../..")
  },
  // OSS SDK 的 urllib 以可选 require 形式引用 proxy-agent，交给 Node 运行时解析。
  serverExternalPackages: ["urllib"]
};
export default nextConfig;
