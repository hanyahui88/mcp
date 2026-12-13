"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Form, Input, Modal, Select, Space, Table, Tag, Typography, App } from "antd";
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";

interface ProviderRow {
  id: string; provider: string; displayName: string; model: string;
  baseUrl: string | null; enabled: boolean; isDefault: boolean;
  personalFallbackPolicy: string; timeoutMs: number;
}
interface CredentialRow { credentialId: string; scope: string; status: string; expiresAt: string | null }

/** Provider 列表、创建、测试与 BYOK Key 管理；页面从不读取 Key 明文。 */
export function ProvidersView() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<ProviderRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [target, setTarget] = useState<ProviderRow | null>(null);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    try { setRows((await apiGet<{ items: ProviderRow[] }>("/api/v1/providers")).items); setError(null); }
    catch (cause) { setError(cause instanceof ApiClientError ? cause.message : "Provider 加载失败"); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    try { await action(); message.success(success); await load(); }
    catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "操作失败"); }
  };

  return (
    <div>
      <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 16 }}>
        <Typography.Title level={2} style={{ margin: 0 }}>模型 Provider</Typography.Title>
        <Button type="primary" onClick={() => setCreating(true)}>新建 Provider</Button>
      </Space>
      {error ? <Alert type="error" showIcon title={error} /> : null}
      <Table<ProviderRow>
        rowKey="id" dataSource={rows} pagination={false}
        columns={[
          { title: "名称", dataIndex: "displayName" },
          { title: "协议", dataIndex: "provider" },
          { title: "模型", dataIndex: "model" },
          { title: "状态", dataIndex: "enabled", render: (enabled: boolean, row) =>
            <Tag color={enabled ? "green" : "red"}>{enabled ? (row.isDefault ? "默认" : "启用") : "禁用"}</Tag> },
          { title: "回退", dataIndex: "personalFallbackPolicy" },
          { title: "操作", render: (_, row) => (
            <Space>
              <Button size="small" onClick={() => void run(
                () => apiPost(`/api/v1/providers/${row.id}/test`), "Provider 测试完成")}>测试</Button>
              <Button size="small" onClick={() => setTarget(row)}>BYOK Key</Button>
            </Space>
          ) }
        ]}
      />
      <Modal title="新建 Provider" open={creating} onCancel={() => setCreating(false)}
        onOk={() => void form.validateFields().then(async (values) => {
          await run(() => apiPost("/api/v1/providers", values), "Provider 已创建");
          setCreating(false); form.resetFields();
        })}>
        <Form form={form} layout="vertical" initialValues={{
          provider: "openai-compatible", enabled: true, isDefault: false,
          personalFallbackPolicy: "disabled", timeoutMs: 60000
        }}>
          <Form.Item name="provider" label="协议" rules={[{ required: true }]}>
            <Select options={["qwen", "deepseek", "claude", "openai-compatible"].map((value) => ({ value }))} />
          </Form.Item>
          <Form.Item name="displayName" label="名称" rules={[{ required: true }]}><Input maxLength={120} /></Form.Item>
          <Form.Item name="model" label="模型" rules={[{ required: true }]}><Input maxLength={160} /></Form.Item>
          <Form.Item name="baseUrl" label="Base URL（可选 HTTPS）"><Input placeholder="https://api.example.com/v1" /></Form.Item>
          <Form.Item name="personalFallbackPolicy" label="回退策略">
            <Select options={["disabled", "tenant_shared_if_personal_absent"].map((value) => ({ value }))} />
          </Form.Item>
        </Form>
      </Modal>
      {target ? <CredentialsModal provider={target} onClose={() => setTarget(null)} /> : null}
    </div>
  );
}

function CredentialsModal({ provider, onClose }: { provider: ProviderRow; onClose: () => void }) {
  const { message } = App.useApp();
  const [rows, setRows] = useState<CredentialRow[]>([]);
  const [form] = Form.useForm<{ scope: string; secret: string; expiresAt?: string }>();
  const load = useCallback(async () => {
    try { setRows((await apiGet<{ items: CredentialRow[] }>(
      `/api/v1/providers/${provider.id}/credentials`)).items); }
    catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "凭证加载失败"); }
  }, [provider.id, message.error]);
  useEffect(() => { void load(); }, [load]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    try { await action(); message.success(success); await load(); }
    catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "操作失败"); }
  };

  return (
    <Modal title={`${provider.displayName} · BYOK Key`} open width={760} footer={null} onCancel={onClose}>
      <Form form={form} layout="inline" style={{ marginBottom: 16 }} initialValues={{ scope: "personal" }}>
        <Form.Item name="scope"><Select style={{ width: 150 }} options={[
          { value: "personal" }, { value: "tenant_shared" }
        ]} /></Form.Item>
        <Form.Item name="secret" rules={[{ required: true }]}>
          <Input.Password placeholder="模型 API Key" autoComplete="new-password" style={{ width: 240 }} />
        </Form.Item>
        <Button type="primary" onClick={() => void form.validateFields().then(async (values) => {
          await run(() => apiPost(`/api/v1/providers/${provider.id}/credentials`, values), "Key 已验证并保存");
          form.resetFields();
        })}>添加 Key</Button>
      </Form>
      <Table<CredentialRow> rowKey="credentialId" dataSource={rows} size="small" pagination={false}
        columns={[
          { title: "范围", dataIndex: "scope" },
          { title: "状态", dataIndex: "status" },
          { title: "到期", dataIndex: "expiresAt", render: (value: string | null) =>
            value ? new Date(value).toLocaleString() : "—" },
          { title: "操作", render: (_, row) => (
            <Space>
              <Button size="small" onClick={() => void run(
                () => apiPost(`/api/v1/provider-credentials/${row.credentialId}/validate`), "验证完成")}>验证</Button>
              <Button size="small" onClick={() => void run(
                () => apiPost(`/api/v1/provider-credentials/${row.credentialId}/revoke`), "已撤销")}>撤销</Button>
            </Space>
          ) }
        ]} />
    </Modal>
  );
}