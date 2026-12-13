"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, App } from "antd";
import { ApiClientError, apiDelete, apiGet, apiPost } from "@/lib/api-client";

interface CredentialRow {
  credentialId: string;
  scope: "personal" | "tenant_shared";
  status: string;
  ownerUserId: string | null;
  expiresAt: string | null;
  lastValidatedAt: string | null;
}

interface Props { connection: { id: string; name: string }; onClose: () => void }

/** 连接凭证：脱敏状态、添加、验证、撤销与删除；明文只在提交时存在。 */
export function CredentialsPanel({ connection, onClose }: Props) {
  const { message } = App.useApp();
  const [rows, setRows] = useState<CredentialRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form] = Form.useForm<{ scope: "personal" | "tenant_shared"; secret: string; expiresAt?: string }>();

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await apiGet<{ items: CredentialRow[] }>(`/api/v1/connections/${connection.id}/credentials`);
      setRows(data.items);
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : "凭证加载失败");
    }
  }, [connection.id]);

  useEffect(() => { void load(); }, [load]);

  const run = async (operation: () => Promise<unknown>, success: string) => {
    try { await operation(); message.success(success); await load(); }
    catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "操作失败"); }
  };

  const add = async () => {
    const values = await form.validateFields();
    await run(() => apiPost(`/api/v1/connections/${connection.id}/credentials`, values), "凭证已验证并保存");
    form.resetFields();
  };

  return (
    <Modal title={`${connection.name} · 凭证`} open width={860} footer={null} onCancel={onClose}>
      {error ? <p role="alert" style={{ color: "#cf1322" }}>{error}</p> : null}
      <Form form={form} layout="inline" style={{ marginBottom: 16 }}
        initialValues={{ scope: "personal" }}>
        <Form.Item name="scope" rules={[{ required: true }]}>
          <Select style={{ width: 160 }} options={[
            { value: "personal", label: "个人凭证" },
            { value: "tenant_shared", label: "租户共享" }
          ]} />
        </Form.Item>
        <Form.Item name="secret" rules={[{ required: true, message: "请输入凭证" }]}>
          <Input.Password placeholder="Token / API Key" autoComplete="new-password" style={{ width: 220 }} />
        </Form.Item>
        <Form.Item name="expiresAt">
          <Input placeholder="到期时间（ISO，可选）" style={{ width: 200 }} />
        </Form.Item>
        <Button type="primary" onClick={() => void add()}>添加凭证</Button>
      </Form>
      <Table<CredentialRow>
        rowKey="credentialId"
        dataSource={rows}
        size="small"
        pagination={false}
        columns={[
          { title: "范围", dataIndex: "scope", render: (value: string) => <Tag>{value}</Tag> },
          { title: "状态", dataIndex: "status", render: (value: string) => <Tag color={value === "active" ? "green" : "red"}>{value}</Tag> },
          { title: "所有者", dataIndex: "ownerUserId", render: (value: string | null) => value ?? "共享" },
          { title: "到期", dataIndex: "expiresAt", render: (value: string | null) => value ? new Date(value).toLocaleString() : "—" },
          {
            title: "操作",
            render: (_, row) => (
              <Space>
                <Button size="small" onClick={() => void run(
                  () => apiPost(`/api/v1/credentials/${row.credentialId}/validate`), "凭证验证完成")}>验证</Button>
                <Button size="small" onClick={() => void run(
                  () => apiPost(`/api/v1/credentials/${row.credentialId}/revoke`), "凭证已撤销")}>撤销</Button>
                <Popconfirm title="删除凭证元数据与密文？" onConfirm={() => void run(
                  () => apiDelete(`/api/v1/credentials/${row.credentialId}`), "凭证已删除")}>
                  <Button size="small" danger>删除</Button>
                </Popconfirm>
              </Space>
            )
          }
        ]}
      />
    </Modal>
  );
}