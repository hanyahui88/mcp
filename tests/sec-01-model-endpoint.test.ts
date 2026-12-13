import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertPublicModelEndpoint,
  isPublicAddress,
  type ModelEndpointResolver
} from "../adapters/model-providers/src/endpoint-policy.js";

const resolver = (...addresses: string[]): ModelEndpointResolver => async () => addresses.map((address) => ({ address }));

test("SEC-01 model endpoints reject non-HTTPS URLs and embedded credentials", async () => {
  await assert.rejects(assertPublicModelEndpoint("http://api.example.io", resolver("93.184.216.34")));
  await assert.rejects(assertPublicModelEndpoint("https://user:pass@api.example.io", resolver("93.184.216.34")));
  await assert.rejects(assertPublicModelEndpoint("not a url", resolver("93.184.216.34")));
});

test("SEC-01 model endpoints reject private, loopback, link-local and metadata literals", async () => {
  for (const address of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "0.0.0.0", "[::1]", "[fc00::1]", "[fe80::1]"
  ]) {
    await assert.rejects(
      assertPublicModelEndpoint(`https://${address}/v1`, resolver("93.184.216.34")),
      `expected ${address} to be rejected`
    );
  }
});

test("SEC-01 model endpoints reject hostnames resolving to any private address", async () => {
  await assert.rejects(
    assertPublicModelEndpoint("https://internal.example.io/v1", resolver("93.184.216.34", "10.0.0.8"))
  );
  await assert.rejects(assertPublicModelEndpoint("https://internal.example.io/v1", resolver()));
  await assert.rejects(
    assertPublicModelEndpoint("https://mapped.example.io/v1", resolver("::ffff:127.0.0.1"))
  );
  await assert.rejects(
    assertPublicModelEndpoint("https://internal.test/v1", resolver("10.0.0.8"))
  );
});

test("SEC-01 model endpoints allow public HTTPS hosts and public address classification is strict", async () => {
  await assertPublicModelEndpoint("https://api.example.io/v1", resolver("93.184.216.34"));
  assert.equal(isPublicAddress("93.184.216.34"), true);
  assert.equal(isPublicAddress("8.8.8.8"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
  for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "224.0.0.1", "::1", "fd00::1", "fe80::1",
    "2002:7f00:1::", "64:ff9b::7f00:1", "2001:0:0:0:0:0:0:1", "100::1"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
});