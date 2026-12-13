"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Space, Spin, Table, Tag, Typography, App } from "antd";
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";
import { ConnectionForm, type ConnectionInput } from "./connection-form";
import { CredentialsPanel } from "./credentials-panel";

export interface ConnectionRow extends ConnectionInput {
  id: string;
  configVersion: number;
  status: "active" | "disabled" | "unhealthy";
  createdAt: string;
  updatedAt: string;
}

/** 业务连接列表：创建、编辑、启停、测试与凭证管理。 */
export function ConnectionsView() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<ConnectionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ConnectionRow | null | undefined>(undefined);
  const [credentialTarget, setCredentialTarget] = useState<ConnectionRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGet<{ items: ConnectionRow[] }>("/api/v1/connections");
      setRows(data.items);
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : "连接列表加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const action = async (run: () => Promise<unknown>, success: string) => {
    try { await run(); message.success(success); await load(); }
    catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "操作失败"); }
  };

  if (loading) return <Spin description="加载连接…"><div style={{ minHeight: 120 }} /></Spin>;
  if (error) return <Alert type="error" showIcon title={error} action={<Button onClick={() => void load()}>重试</Button>} />;

  return (
    <div>
      <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 16 }}>
        <Typography.Title level={2} style={{ margin: 0 }}>业务连接</Typography.Title>
        <Button type="primary" onClick={() => setEditing(null)}>新建连接</Button>
      </Space>
      <Table<ConnectionRow>
        rowKey="id"
        dataSource={rows}
        pagination={false}
        columns={[
          { title: "名称", dataIndex: "name" },
          { title: "系统", dataIndex: "systemType" },
          { title: "环境", dataIndex: "environment" },
          { title: "认证", dataIndex: "authType" },
          { title: "状态", dataIndex: "status", render: (value: string) => <Tag color={value === "active" ? "green" : "red"}>{value}</Tag> },
          {
            title: "操作",
            render: (_, row) => (
              <Space wrap>
                <Button size="small" onClick={() => void action(
                  () => apiPost(`/api/v1/connections/${row.id}/test`), "连接可达性测试完成")}>测试</Button>
                <Button size="small" onClick={() => setEditing(row)}>编辑</Button>
                <Button size="small" onClick={() => setCredentialTarget(row)}>凭证</Button>
                <Button size="small" onClick={() => void action(
                  () => apiPost(`/api/v1/connections/${row.id}/${row.status === "active" ? "disable" : "enable"}`),
                  row.status === "active" ? "连接已停用" : "连接已启用")}>
                  {row.status === "active" ? "停用" : "启用"}
                </Button>
              </Space>
            )
          }
        ]}
      />
      {editing !== undefined ? (
        <ConnectionForm connection={editing} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); void load(); }} />
      ) : null}
      {credentialTarget ? (
        <CredentialsPanel connection={credentialTarget} onClose={() => setCredentialTarget(null)} />
      ) : null}
    </div>
  );
}
