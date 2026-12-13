import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { LookupAddress } from "node:dns";
import { ConnectorError } from "./errors.js";
import { isLocalHostname, isPublicAddress } from "./ip-policy.js";

export interface PinnedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}
export type DnsResolver = (hostname: string) => Promise<readonly PinnedAddress[]>;

function hasControlCharacter(value: string, includeSpace = false): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x7f || code < (includeSpace ? 0x21 : 0x20)) return true;
  }
  return false;
}

export const defaultDnsResolver: DnsResolver = async (hostname) => {
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  return addresses.map((item: LookupAddress) => ({
    address: item.address,
    family: item.family as 4 | 6
  }));
};

export function validateDestinationUrl(url: URL, allowedPorts: readonly number[]): void {
  if (url.protocol !== "https:") throw new ConnectorError("UNSAFE_PROTOCOL", "Only HTTPS destinations are allowed");
  if (!url.hostname || url.hostname.endsWith(".") || url.username || url.password || url.hash) {
    throw new ConnectorError("INVALID_URL", "Connector URL is invalid");
  }
  const port = url.port ? Number(url.port) : 443;
  if (!Number.isInteger(port) || !allowedPorts.includes(port)) {
    throw new ConnectorError("UNSAFE_PORT", "Connector destination port is not allowed");
  }
}

function parseHttpsUrl(value: string, allowedPorts: readonly number[]): URL {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096 ||
      value.trim() !== value || hasControlCharacter(value, true)) {
    throw new ConnectorError("INVALID_URL", "Connector URL is invalid");
  }
  let url: URL;
  try { url = new URL(value); }
  catch { throw new ConnectorError("INVALID_URL", "Connector URL is invalid"); }
  validateDestinationUrl(url, allowedPorts);
  return url;
}

/** 将工具路径安全地拼接到可信 Base URL 路径下，禁止绝对 URL 和路径逃逸。 */
export function buildTargetUrl(
  baseUrl: string,
  path: string,
  query: Readonly<Record<string, string | number | boolean | readonly string[]>> | undefined,
  allowedPorts: readonly number[]
): URL {
  const base = parseHttpsUrl(baseUrl, allowedPorts);
  if (base.search || base.hash) throw new ConnectorError("INVALID_URL", "Base URL must not contain query or fragment");
  if (typeof path !== "string" || path.length > 2048 ||
      !path.startsWith("/") || path.startsWith("//") ||
      path.includes("\\") || path.includes("?") || path.includes("#") ||
      hasControlCharacter(path) || /%(?:2f|5c)/i.test(path)) {
    throw new ConnectorError("INVALID_URL", "Connector path is invalid");
  }
  let decodedPath: string;
  try { decodedPath = decodeURIComponent(path); }
  catch { throw new ConnectorError("INVALID_URL", "Connector path encoding is invalid"); }
  if (decodedPath.includes("\\") ||
      decodedPath.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new ConnectorError("INVALID_URL", "Connector path traversal is not allowed");
  }

  const basePath = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
  const relativePath = path.replace(/^\//, "");
  const target = new URL(relativePath, base.origin + basePath);
  if (target.origin !== base.origin || !target.pathname.startsWith(basePath)) {
    throw new ConnectorError("INVALID_URL", "Connector path escapes the configured Base URL");
  }
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (!key || key.length > 256 || hasControlCharacter(key)) {
        throw new ConnectorError("INVALID_URL", "Connector query parameter is invalid");
      }
      const values = Array.isArray(value) ? value : [value];
      for (const item of values) {
        if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") {
          throw new ConnectorError("INVALID_URL", "Connector query parameter is invalid");
        }
        target.searchParams.append(key, String(item));
      }
    }
  }
  return target;
}

/** 每次请求/重定向均重新解析 DNS，并将实际 socket 固定到已校验 IP。 */
export async function resolvePinnedAddress(url: URL, resolver: DnsResolver, timeoutMs = 5_000): Promise<PinnedAddress> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!hostname || isLocalHostname(hostname)) {
    throw new ConnectorError("SSRF_BLOCKED", "Connector destination is not publicly routable", undefined, {
      reason: "LOCAL_HOSTNAME",
      hostname
    });
  }
  const literalFamily = isIP(hostname);
  if (literalFamily) {
    if (!isPublicAddress(hostname)) {
      throw new ConnectorError("SSRF_BLOCKED", "Connector destination is not publicly routable", undefined, {
        reason: "NON_PUBLIC_IP_LITERAL",
        hostname,
        addressFamily: literalFamily
      });
    }
    return { address: hostname, family: literalFamily as 4 | 6 };
  }
  let addresses: readonly PinnedAddress[];
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    addresses = await Promise.race([
      resolver(hostname),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new ConnectorError("TIMEOUT", "Connector DNS resolution timed out")), timeoutMs);
      })
    ]);
  } catch (error) {
    if (error instanceof ConnectorError) throw error;
    throw new ConnectorError("DNS_RESOLUTION_FAILED", "Connector destination DNS resolution failed", undefined, {
      reason: "DNS_LOOKUP_FAILED",
      hostname
    }, error);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
  if (addresses.length === 0) {
    throw new ConnectorError("SSRF_BLOCKED", "Connector destination has no DNS addresses", undefined, {
      reason: "DNS_NO_RECORDS",
      hostname
    });
  }
  const invalidFamily = addresses.some((item) => item.family !== 4 && item.family !== 6);
  if (invalidFamily) {
    throw new ConnectorError("SSRF_BLOCKED", "Connector destination returned an invalid address family", undefined, {
      reason: "DNS_INVALID_ADDRESS_FAMILY",
      hostname,
      addressCount: addresses.length
    });
  }
  const familyMismatch = addresses.some((item) => isIP(item.address) !== item.family);
  if (familyMismatch) {
    throw new ConnectorError("SSRF_BLOCKED", "Connector destination returned an address family mismatch", undefined, {
      reason: "DNS_ADDRESS_FAMILY_MISMATCH",
      hostname,
      addressCount: addresses.length
    });
  }
  const nonPublic = addresses.filter((item) => !isPublicAddress(item.address));
  if (nonPublic.length > 0) {
    throw new ConnectorError("SSRF_BLOCKED", "Connector destination resolved to a non-public address", undefined, {
      reason: "DNS_CONTAINS_NON_PUBLIC_ADDRESS",
      hostname,
      addressCount: addresses.length,
      rejectedAddressCount: nonPublic.length,
      rejectedAddressFamilies: [...new Set(nonPublic.map((item) => item.family))].join(",")
    });
  }
  const first = addresses[0];
  if (!first) throw new ConnectorError("DNS_RESOLUTION_FAILED", "Connector destination DNS resolution failed");
  return first;
}


/**
 * 保存连接时执行与 Connector 相同的 HTTPS/端口/DNS 公网地址校验，但不发起业务请求。
 * 执行请求时 Connector 仍会重新解析并 pin DNS，不能把保存时的检查当作执行时授权。
 */
export async function validateConnectorBaseUrl(value: string, allowedPorts: readonly number[] = [443]): Promise<string> {
  const url = parseHttpsUrl(value, allowedPorts);
  if (url.search || url.hash) {
    throw new ConnectorError("INVALID_URL", "Base URL must not contain query or fragment");
  }
  await resolvePinnedAddress(url, defaultDnsResolver);
  return url.toString().replace(/\/$/, "");
}
