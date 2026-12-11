import path from "node:path";
import type { NextConfig } from "next";

// Web API 复用仓库根目录的 SEC-01 Connector Port Adapter；显式将 monorepo 根设为 Turbopack 边界。
const nextConfig: NextConfig = {
  turbopack: {
    root: path.resolve(process.cwd(), "../..")
  }
};
export default nextConfig;
