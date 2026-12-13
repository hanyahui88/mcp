/** 浏览器端 API 客户端；统一解包 {code,message,data} 并在错误时抛出稳定错误码。 */
export class ApiClientError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    headers: { accept: "application/json", ...(init?.headers ?? {}) }
  });
  const payload = await response.json().catch(() => null) as
    { code?: string; message?: string; data?: T } | null;
  if (!response.ok) {
    throw new ApiClientError(payload?.code ?? "REQUEST_FAILED", response.status,
      payload?.message ?? `请求失败（HTTP ${response.status}）`);
  }
  return payload?.data as T;
}

export function apiGet<T>(path: string): Promise<T> {
  return request<T>(path);
}

export function apiPost<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    ...(body === undefined ? {} : {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    })
  });
}

export function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

export function apiDelete<T>(path: string): Promise<T> {
  return request<T>(path, { method: "DELETE" });
}