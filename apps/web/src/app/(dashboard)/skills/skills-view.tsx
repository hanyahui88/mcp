"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Form, Input, Modal, Space, Table, Tag, Typography, App } from "antd";
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";

interface SkillRow {
  id: string; ownerScope: "platform" | "tenant"; name: string; description: string;
  status: string; currentVersion: number;
}

/** 租户 Skill 列表、Draft 创建、发布与禁用。 */
export function SkillsView() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<SkillRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    try { setRows((await apiGet<{ items: SkillRow[] }>("/api/v1/skills")).items); setError(null); }
    catch (cause) { setError(cause instanceof ApiClientError ? cause.message : "Skill 加载失败"); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    try { await action(); message.success(success); await load(); }
    catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "操作失败"); }
  };

  // Draft 的 currentVersion 为空；发布前取最新的不可变版本。
  const publish = (skillId: string) => run(async () => {
    const versions = await apiGet<{ items: Array<{ version: number }> }>(
      `/api/v1/skills/${skillId}/versions`);
    const version = Math.max(...versions.items.map((item) => item.version));
    if (!Number.isFinite(version)) throw new Error("SKILL_VERSION_NOT_FOUND");
    await apiPost(`/api/v1/skills/${skillId}/publish`, { version });
  }, "Skill 已发布");

  return (
    <div>
      <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 16 }}>
        <Typography.Title level={2} style={{ margin: 0 }}>Skills</Typography.Title>
        <Button type="primary" onClick={() => setCreating(true)}>新建 Skill</Button>
      </Space>
      {error ? <Alert type="error" showIcon title={error} /> : null}
      <Table<SkillRow> rowKey="id" dataSource={rows} pagination={false}
        columns={[
          { title: "名称", dataIndex: "name" },
          { title: "作用域", dataIndex: "ownerScope", render: (value: string) => <Tag>{value}</Tag> },
          { title: "状态", dataIndex: "status", render: (value: string) =>
            <Tag color={value === "published" ? "green" : "default"}>{value}</Tag> },
          { title: "当前版本", dataIndex: "currentVersion" },
          { title: "操作", render: (_, row) => row.ownerScope === "tenant" ? (
            <Space>
              <Button size="small" onClick={() => void publish(row.id)}>发布</Button>
              <Button size="small" danger onClick={() => void run(
                () => apiPost(`/api/v1/skills/${row.id}/disable`), "Skill 已禁用")}>禁用</Button>
            </Space>
          ) : null }
        ]} />
      <Modal title="新建 Skill" open={creating} onCancel={() => setCreating(false)}
        onOk={() => void form.validateFields().then(async (values) => {
          await run(() => apiPost("/api/v1/skills", values), "Skill Draft 已创建");
          setCreating(false); form.resetFields();
        })}>
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="名称" rules={[
            { required: true }, { pattern: /^[a-z][a-z0-9-]{0,159}$/, message: "小写字母开头，可含数字和连字符" }
          ]}><Input maxLength={160} /></Form.Item>
          <Form.Item name="description" label="描述"><Input maxLength={2000} /></Form.Item>
          <Form.Item name="content" label="SKILL.md 内容" rules={[{ required: true }]}>
            <Input.TextArea rows={8} maxLength={256 * 1024} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}