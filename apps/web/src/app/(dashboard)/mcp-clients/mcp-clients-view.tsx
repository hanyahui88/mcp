"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Popconfirm, Space, Table, Tag, Typography, App } from "antd";
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";

interface ClientRow {
  id: string; ownerScope: string; clientName: string; externalClientId: string;
  registrationType: string; status: string;
}
interface AuthorizationRow {
  id: string; clientName: string | null; externalClientId: string | null;
  scopes: string[]; expiresAt: string; revokedAt: string | null; active: boolean;
}

/** MCP 客户端与 OAuth 授权；撤销后 MCP 在线 introspection 会立即拒绝后续请求。 */
export function McpClientsView() {
  const { message } = App.useApp();
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [authorizations, setAuthorizations] = useState<AuthorizationRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [clientData, authorizationData] = await Promise.all([
        apiGet<{ items: ClientRow[] }>("/api/v1/mcp-clients"),
        apiGet<{ items: AuthorizationRow[] }>("/api/v1/oauth-authorizations")
      ]);
      setClients(clientData.items);
      setAuthorizations(authorizationData.items);
      setError(null);
    } catch (cause) { setError(cause instanceof ApiClientError ? cause.message : "MCP 数据加载失败"); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const revoke = async (authorizationId: string) => {
    try {
      await apiPost(`/api/v1/oauth-authorizations/${authorizationId}/revoke`);
      message.success("授权已撤销");
      await load();
    } catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "撤销失败"); }
  };

  return (
    <div>
      <Typography.Title level={2}>MCP 客户端</Typography.Title>
      {error ? <Alert type="error" showIcon title={error} /> : null}
      <Typography.Title level={4}>可见客户端</Typography.Title>
      <Table<ClientRow> rowKey="id" dataSource={clients} size="small" pagination={false} style={{ marginBottom: 24 }}
        columns={[
          { title: "名称", dataIndex: "clientName" },
          { title: "External Client ID", dataIndex: "externalClientId", ellipsis: true },
          { title: "作用域", dataIndex: "ownerScope" },
          { title: "注册方式", dataIndex: "registrationType" },
          { title: "状态", dataIndex: "status", render: (value: string) =>
            <Tag color={value === "active" ? "green" : "red"}>{value}</Tag> }
        ]} />
      <Typography.Title level={4}>OAuth 授权</Typography.Title>
      <Table<AuthorizationRow> rowKey="id" dataSource={authorizations} size="small" pagination={{ pageSize: 20 }}
        columns={[
          { title: "客户端", dataIndex: "clientName", render: (value: string | null) => value ?? "—" },
          { title: "Scopes", dataIndex: "scopes", render: (value: string[]) => value.join(", ") },
          { title: "状态", dataIndex: "active", render: (active: boolean, row) =>
            <Tag color={row.revokedAt ? "red" : active ? "green" : "default"}>
              {row.revokedAt ? "已撤销" : active ? "有效" : "已过期"}
            </Tag> },
          { title: "过期", dataIndex: "expiresAt", render: (value: string) => new Date(value).toLocaleString() },
          { title: "操作", render: (_, row) => row.active ? (
            <Space><Popconfirm title="撤销后已签发 Access Token 将立即失效" onConfirm={() => void revoke(row.id)}>
              <Button size="small" danger>撤销</Button>
            </Popconfirm></Space>
          ) : null }
        ]} />
    </div>
  );
}