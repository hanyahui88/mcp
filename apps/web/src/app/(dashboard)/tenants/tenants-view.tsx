"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Form, Input, Modal, Space, Spin, Table, Tag, Typography, App } from "antd";
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";
import { MembersPanel } from "./members-panel";

interface TenantRow {
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  role: "owner" | "admin" | "member";
  tenantStatus: string;
}

const ROLE_COLOR: Record<string, string> = { owner: "gold", admin: "blue", member: "default" };

/** 租户列表、创建与切换；成员管理在选中租户后展开。 */
export function TenantsView() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<TenantRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<TenantRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm<{ name: string; slug: string }>();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGet<{ items: TenantRow[] }>("/api/v1/tenants");
      setRows(data.items);
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : "租户列表加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const create = async () => {
    const values = await form.validateFields();
    try {
      await apiPost("/api/v1/tenants", values);
      message.success("租户已创建");
      setCreating(false);
      form.resetFields();
      await load();
    } catch (cause) {
      message.error(cause instanceof ApiClientError ? cause.message : "创建失败");
    }
  };

  const switchTenant = async (tenantId: string) => {
    try {
      await apiPost(`/api/v1/tenants/${tenantId}/switch`);
      window.location.reload();
    } catch (cause) {
      message.error(cause instanceof ApiClientError ? cause.message : "切换失败");
    }
  };

  if (loading) return <Spin description="加载租户…"><div style={{ minHeight: 120 }} /></Spin>;
  if (error) return <Alert type="error" showIcon title={error} action={<Button onClick={() => void load()}>重试</Button>} />;

  return (
    <div>
      <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 16 }}>
        <Typography.Title level={2} style={{ margin: 0 }}>租户与成员</Typography.Title>
        <Button type="primary" onClick={() => setCreating(true)}>创建租户</Button>
      </Space>
      <Table<TenantRow>
        rowKey="tenantId"
        dataSource={rows}
        pagination={false}
        columns={[
          { title: "租户", dataIndex: "tenantName" },
          { title: "Slug", dataIndex: "tenantSlug" },
          { title: "角色", dataIndex: "role", render: (role: string) => <Tag color={ROLE_COLOR[role]}>{role}</Tag> },
          { title: "状态", dataIndex: "tenantStatus" },
          {
            title: "操作",
            render: (_, row) => (
              <Space>
                <Button size="small" onClick={() => void switchTenant(row.tenantId)}>切换</Button>
                <Button size="small" onClick={() => setSelected(row)}>成员与邀请</Button>
              </Space>
            )
          }
        ]}
      />
      {selected ? (
        <MembersPanel tenant={selected} onClose={() => setSelected(null)} />
      ) : null}
      <Modal title="创建租户" open={creating} onOk={() => void create()} onCancel={() => setCreating(false)}>
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true, message: "请输入租户名称" }]}>
            <Input maxLength={160} />
          </Form.Item>
          <Form.Item name="slug" label="Slug" rules={[
            { required: true, message: "请输入 slug" },
            { pattern: /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/, message: "小写字母、数字和连字符" }
          ]}>
            <Input maxLength={80} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}