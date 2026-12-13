import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface ModelEndpointAddress {
  readonly address: string;
}

export type ModelEndpointResolver = (hostname: string) => Promise<readonly ModelEndpointAddress[]>;

const defaultResolver: ModelEndpointResolver = async (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

/**
 * 模型 Provider 的租户可配置 Base URL 也必须执行 SSRF 检查。
 *
 * Connector 面向 REST Tool，不支持模型流式响应，因此模型适配器使用本守卫 +
 * 禁止重定向；DNS 解析后仍存在 rebinding 窗口，生产应叠加出站网络策略。
 */
export async function assertPublicModelEndpoint(
  endpoint: string | URL,
  resolver: ModelEndpointResolver = defaultResolver
): Promise<void> {
  let url: URL;
  try { url = endpoint instanceof URL ? endpoint : new URL(endpoint); } catch { throw new Error("模型 Base URL 不合法"); }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) {
    throw new Error("模型 Base URL 必须是 HTTPS 地址且不得包含凭证");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (hostname === "localhost") throw new Error("模型 Base URL 不允许指向本机");
  if (isIP(hostname)) {
    if (!isPublicAddress(hostname)) throw new Error("模型 Base URL 不允许指向内网或保留地址");
    return;
  }
  // 保留测试域名也必须解析成功并通过公网地址检查；测试通过注入 endpointPolicy 绕过。
  const addresses = await resolver(hostname);
  if (!addresses.length) throw new Error("模型 Base URL 无法解析到公网地址");
  if (addresses.some((item) => !isPublicAddress(item.address))) {
    throw new Error("模型 Base URL 解析到内网或保留地址");
  }
}

/** 公共地址判定；私网、回环、链路本地、保留和云元数据网段全部拒绝。 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address.toLowerCase().split("%")[0] ?? "");
  return false;
}

function isPublicIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && parts[2] === 0) return false;
  if (a === 192 && b === 0 && parts[2] === 2) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && parts[2] === 100) return false;
  if (a === 203 && b === 0 && parts[2] === 113) return false;
  if (a >= 224) return false;
  return true;
}

function isPublicIpv6(address: string): boolean {
  if (!address || address === "::" || address === "::1") return false;
  if (address.startsWith("fc") || address.startsWith("fd")) return false;
  if (/^fe[89ab]/.test(address)) return false;
  if (address.startsWith("ff")) return false;
  if (address.startsWith("2001:db8")) return false;
  // 6to4、NAT64、Teredo 和 discard-only 前缀可映射到私网 IPv4，统一拒绝。
  if (address.startsWith("2002:") || address.startsWith("64:ff9b::") ||
      address.startsWith("2001:0:") || address.startsWith("100:")) return false;
  // IPv4 映射地址按内嵌 IPv4 判定，避免 ::ffff:127.0.0.1 绕过。
  if (address.startsWith("::ffff:")) return isPublicIpv4(address.slice(7));
  return true;
}