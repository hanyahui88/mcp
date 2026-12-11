#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError
} from "@modelcontextprotocol/client";
import type {
  OAuthClientProvider,
  OAuthDiscoveryState
} from "@modelcontextprotocol/client";

const REDIRECT_URL = "http://localhost:8090/callback";
const CALLBACK_HOST = "127.0.0.1";
const CALLBACK_PORT = 8090;
const CALLBACK_PATH = "/callback";
const DEFAULT_SCOPE = "tools:read tools:call";

type StoredClientInformation = NonNullable<
  Awaited<ReturnType<OAuthClientProvider["clientInformation"]>>
>;
type StoredTokens = NonNullable<
  Awaited<ReturnType<OAuthClientProvider["tokens"]>>
>;

class InMemoryOAuthProvider implements OAuthClientProvider {
  readonly clientMetadataUrl: string;
  private stateValue?: string;
  private verifier?: string;
  private tokenSet?: StoredTokens;
  private clientInfo?: StoredClientInformation;
  private discovery?: OAuthDiscoveryState;

  constructor(
    private readonly issuer: string,
    private readonly scope: string,
    clientMetadataUrl: string
  ) {
    this.clientMetadataUrl = clientMetadataUrl;
  }

  get redirectUrl(): string {
    return REDIRECT_URL;
  }

  get clientMetadata() {
    return {
      client_name: "MCP AUTH-01 Standard SDK PoC",
      application_type: "native",
      redirect_uris: [REDIRECT_URL],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: this.scope
    };
  }

  state(): string {
    this.stateValue = randomUUID();
    return this.stateValue;
  }

  expectedState(): string | undefined {
    return this.stateValue;
  }

  clientInformation(ctx?: { issuer: string }) {
    if (ctx && ctx.issuer !== this.issuer) return undefined;
    return this.clientInfo;
  }

  saveClientInformation(info: StoredClientInformation, ctx?: { issuer: string }): void {
    if (ctx && ctx.issuer !== this.issuer) {
      throw new Error("Authorization server issuer mismatch while saving client metadata.");
    }
    this.clientInfo = info;
  }

  tokens(ctx?: { issuer: string }) {
    if (ctx && ctx.issuer !== this.issuer) return undefined;
    return this.tokenSet;
  }

  saveTokens(tokens: StoredTokens, ctx?: { issuer: string }): void {
    if (ctx && ctx.issuer !== this.issuer) {
      throw new Error("Authorization server issuer mismatch while saving OAuth tokens.");
    }
    this.tokenSet = tokens;
  }

  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new Error("PKCE verifier is unavailable.");
    return this.verifier;
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovery = state;
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovery;
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    const command =
      process.platform === "darwin"
        ? "open"
        : process.platform === "win32"
          ? "cmd"
          : "xdg-open";
    const args =
      process.platform === "win32"
        ? ["/c", "start", "", authorizationUrl.toString()]
        : [authorizationUrl.toString()];

    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.once("error", () => {
      // The URL is shown only as a one-time interactive hand-off, never written to a file or log.
      process.stdout.write(
        "\n无法自动打开浏览器，请手动打开以下一次性授权地址：\n" +
        authorizationUrl.toString() +
        "\n"
      );
    });
    child.unref();
  }
}

async function startCallbackServer(provider: InMemoryOAuthProvider) {
  let resolveCallback!: (params: URLSearchParams) => void;
  let rejectCallback!: (error: Error) => void;
  let settled = false;

  const callbackResult = new Promise<URLSearchParams>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });

  const handleCallback = (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => {
    // Never log request.url: the callback query contains a short-lived authorization code.
    const requestUrl = new URL(request.url ?? "/", REDIRECT_URL);
    if (request.method !== "GET" || requestUrl.pathname !== CALLBACK_PATH) {
      response.writeHead(404, { "cache-control": "no-store" }).end("Not found.");
      return;
    }

    const params = requestUrl.searchParams;
    if (params.get("state") !== provider.expectedState()) {
      response.writeHead(400, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
        .end("OAuth state validation failed. You may close this tab.");
      if (!settled) {
        settled = true;
        rejectCallback(new Error("OAuth state validation failed."));
      }
      return;
    }

    if (params.has("error") || !params.has("code")) {
      response.writeHead(400, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
        .end("Authorization was not completed. You may close this tab.");
      if (!settled) {
        settled = true;
        rejectCallback(new Error("Authorization server returned an OAuth error."));
      }
      return;
    }

    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer"
    }).end("<!doctype html><meta charset=\"utf-8\"><title>授权完成</title><p>授权回调已接收，可以关闭此页面并返回终端。</p>");

    if (!settled) {
      settled = true;
      resolveCallback(params);
    }
  };

  // Browsers may resolve "localhost" to either IPv4 or IPv6. Listen on both
  // loopback interfaces so the registered redirect URI works on either stack.
  const servers = [createServer(handleCallback), createServer(handleCallback)];
  const listen = (server: ReturnType<typeof createServer>, host: string) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(CALLBACK_PORT, host, resolve);
    });
  try {
    await Promise.all([
      listen(servers[0]!, "127.0.0.1"),
      listen(servers[1]!, "::1")
    ]);
  } catch (error) {
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
    })));
    throw error;
  }

  const timeout = setTimeout(() => {
    if (!settled) {
      settled = true;
      rejectCallback(new Error("OAuth callback timed out."));
    }
  }, 5 * 60 * 1000);
  timeout.unref();

  return {
    callbackResult,
    close: async () => {
      clearTimeout(timeout);
      await Promise.all(servers.map((server) => new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      })));
    }
  };
}


async function verifyCimdPreconditions(issuerUrl: string, clientMetadataUrl: string): Promise<void> {
  const metadataUrl = new URL(clientMetadataUrl);
  if (
    metadataUrl.protocol !== "https:" ||
    metadataUrl.pathname === "/" ||
    metadataUrl.search ||
    metadataUrl.hash ||
    metadataUrl.username ||
    metadataUrl.password ||
    Buffer.byteLength(clientMetadataUrl, "utf8") > 120
  ) {
    throw new Error("CIMD URL must be an HTTPS URL with a path, no query or fragment, and at most 120 bytes.");
  }

  const discoveryUrl = new URL(".well-known/openid-configuration", issuerUrl);
  const discoveryResponse = await fetch(discoveryUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(5000)
  });
  if (!discoveryResponse.ok) {
    throw new Error("Auth0 OIDC Discovery preflight failed.");
  }
  const discovery = await discoveryResponse.json() as Record<string, unknown>;
  if (
    discovery.issuer !== issuerUrl ||
    discovery.client_id_metadata_document_supported !== true
  ) {
    throw new Error("Auth0 does not advertise CIMD for this issuer; refusing any DCR fallback.");
  }

  const metadataResponse = await fetch(clientMetadataUrl, {
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(5000)
  });
  const contentType = metadataResponse.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (metadataResponse.status !== 200 || contentType !== "application/json") {
    throw new Error("CIMD document must return HTTP 200 with Content-Type application/json and no redirect.");
  }
  const metadata = await metadataResponse.json() as Record<string, unknown>;
  const redirectUris = metadata.redirect_uris;
  if (
    metadata.client_id !== clientMetadataUrl ||
    !Array.isArray(redirectUris) ||
    !redirectUris.includes(REDIRECT_URL) ||
    metadata.token_endpoint_auth_method !== "none" ||
    metadata.application_type !== "native" ||
    !Array.isArray(metadata.grant_types) ||
    !metadata.grant_types.includes("authorization_code") ||
    !Array.isArray(metadata.response_types) ||
    !metadata.response_types.includes("code") ||
    Object.hasOwn(metadata, "client_secret")
  ) {
    throw new Error("Public CIMD document does not match the expected client identifier, callback, or public-client policy.");
  }
}

async function main(): Promise<void> {
  const issuer = process.env.MCP_AUTH_ISSUER_URL;
  const resourceUrl = process.env.MCP_AUTH_RESOURCE_URL;
  const clientMetadataUrl = process.env.MCP_SDK_CLIENT_METADATA_URL;

  if (!issuer || !resourceUrl || issuer.includes("YOUR_AUTH0_DOMAIN")) {
    throw new Error("Set MCP_AUTH_ISSUER_URL and MCP_AUTH_RESOURCE_URL in the project root .env first.");
  }
  if (!clientMetadataUrl) {
    throw new Error("Set MCP_SDK_CLIENT_METADATA_URL to a public CIMD URL hosted on a domain you control.");
  }

  const issuerUrl = new URL(issuer).toString();
  const serverUrl = new URL(resourceUrl);
  const scope = process.env.MCP_SDK_SCOPE?.trim() || DEFAULT_SCOPE;
  await verifyCimdPreconditions(issuerUrl, clientMetadataUrl);

  const provider = new InMemoryOAuthProvider(issuerUrl, scope, clientMetadataUrl);
  const callback = await startCallbackServer(provider);
  const client = new Client({
    name: "auth01-standard-sdk-client",
    version: "1.0.0"
  });

  const createTransport = () =>
    new StreamableHTTPClientTransport(serverUrl, {
      authProvider: provider,
      onInsufficientScope: "throw"
    });

  let activeTransport: StreamableHTTPClientTransport | undefined;
  try {
    process.stdout.write("AUTH-01 标准 MCP SDK OAuth PoC\n");
    process.stdout.write("MCP Resource: " + serverUrl.toString() + "\n");
    process.stdout.write("Authorization Server: " + issuerUrl + "\n");
    process.stdout.write("Requested scopes: " + scope + "\n");
    process.stdout.write("Registration: CIMD (Client ID Metadata Document)\n");
    process.stdout.write("正在启动 OAuth 授权，请在浏览器中使用独立测试用户登录……\n");

    activeTransport = createTransport();
    try {
      await client.connect(activeTransport);
      throw new Error("MCP endpoint accepted a connection before OAuth authorization.");
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) throw error;
    }

    const callbackParams = await callback.callbackResult;
    await activeTransport.finishAuth(callbackParams);

    // A started transport cannot be restarted; reconnect using a fresh transport.
    activeTransport = createTransport();
    await client.connect(activeTransport);

    const listed = await client.listTools();
    const toolNames = listed.tools.map((tool) => tool.name);
    if (!toolNames.includes("ping")) {
      throw new Error("The authenticated MCP session did not expose the expected read-only ping tool.");
    }

    const pingResult = await client.callTool({ name: "ping", arguments: {} });
    if (pingResult.isError) {
      throw new Error("The authenticated ping tool call returned an MCP error.");
    }

    process.stdout.write("\n<AUTH01_SDK_RESULT>\n");
    process.stdout.write("oauth_authorization=passed\n");
    process.stdout.write("resource_audience=accepted_by_resource_server\n");
    process.stdout.write("tools_list=passed\n");
    process.stdout.write("ping_tool_call=passed\n");
    process.stdout.write("discovered_tools=" + toolNames.join(",") + "\n");
    process.stdout.write("</AUTH01_SDK_RESULT>\n");
    process.stdout.write("PoC 完成。Access Token 仅保存在当前进程内存中，不会输出或写入磁盘。\n");
  } finally {
    await client.close().catch(() => undefined);
    await callback.close();
  }
}

main().catch((error: unknown) => {
  const name = error instanceof Error ? error.name : "UnknownError";
  process.stderr.write("AUTH-01 SDK PoC failed (" + name + ").\n");
  process.stderr.write("请检查 Auth0 手工 CIMD 注册、API Application Access、测试连接和 MCP Server 状态；不要粘贴 Token、授权码或 Secret。\n");
  process.exitCode = 1;
});
