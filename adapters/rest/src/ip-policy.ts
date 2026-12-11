import { BlockList, isIP } from "node:net";

const blockedIpv4 = new BlockList();
const blockedIpv6 = new BlockList();
const globalUnicastIpv6 = new BlockList();

// IPv4：未指定、私有、共享地址、环回、链路本地、文档、基准测试、多播和保留地址。
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4]
] as const) {
  blockedIpv4.addSubnet(network, prefix, "ipv4");
}

// IPv6 仅允许全球单播 2000::/3，并额外拒绝隧道、文档和转换地址段。
globalUnicastIpv6.addSubnet("2000::", 3, "ipv6");
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["::ffff:0:0", 96]
] as const) {
  blockedIpv6.addSubnet(network, prefix, "ipv6");
}

/** 只允许可公开路由的单播地址；未知格式一律拒绝。 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedIpv4.check(address, "ipv4");
  if (family === 6) {
    return globalUnicastIpv6.check(address, "ipv6") &&
      !blockedIpv6.check(address, "ipv6");
  }
  return false;
}

/** 本地/内网专用名称即使 DNS 暂时返回公网 IP 也拒绝。 */
export function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".test") ||
    host.endsWith(".invalid") ||
    host.endsWith(".example");
}
