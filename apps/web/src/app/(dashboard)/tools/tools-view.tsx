"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Form, Input, Modal, Space, Table, Tag, Typography, App } from "antd";
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";
import { OpenApiPanel } from "./openapi-panel";

interface ToolRow {
  id: string; namespace: string; externalName: string; description: string;
  riskLevel: string; versionId: string; version: number;
}

/** 已发布工具发现与受控测试；执行仍由 ToolExecutionService 重新授权。 */
export function ToolsView() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<ToolRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<ToolRow | null>(null);
  const [form] = Form.useForm<{ arguments: string }>();

  const load = useCallback(async () => {
    try { setRows((await apiGet<{ items: ToolRow[] }>("/api/v1/tools")).items); setError(null); }
    catch (cause) { setError(cause instanceof ApiClientError ? cause.message : "工具加载失败"); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const test = async () => {
    if (!target) return;
    try {
      const values = await form.validateFields();
      const args = JSON.parse(values.arguments || "{}") as Record<string, unknown>;
      const data = await apiPost<{ result: unknown }>(`/api/v1/tools/${target.id}/test`, { arguments: args });
      message.success("测试执行完成");
      Modal.info({ title: "测试结果", width: 720, content: <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(data.result, null, 2)}</pre> });
    } catch (cause) {
      message.error(cause instanceof SyntaxError ? "参数必须是合法 JSON"
        : cause instanceof ApiClientError ? cause.message : "测试失败");
    }
  };

  return (
    <div>
      <Typography.Title level={2}>工具与 OpenAPI</Typography.Title>
      {error ? <Alert type="error" showIcon title={error} /> : null}
      <Table<ToolRow> rowKey="id" dataSource={rows} pagination={{ pageSize: 20 }} style={{ marginBottom: 32 }}
        columns={[
          { title: "工具", render: (_, row) => `${row.namespace}.${row.externalName}` },
          { title: "描述", dataIndex: "description", ellipsis: true },
          { title: "风险", dataIndex: "riskLevel", render: (value: string) =>
            <Tag color={value === "high" ? "red" : value === "medium" ? "orange" : "green"}>{value}</Tag> },
          { title: "版本", dataIndex: "version" },
          { title: "操作", render: (_, row) => (
            <Button size="small" onClick={() => { setTarget(row); form.setFieldsValue({ arguments: "{}" }); }}>测试</Button>
          ) }
        ]} />
      <OpenApiPanel />
      <Modal title={target ? `测试 ${target.namespace}.${target.externalName}` : "测试工具"}
        open={Boolean(target)} onOk={() => void test()} onCancel={() => setTarget(null)} width={680}>
        <Form form={form} layout="vertical">
          <Form.Item name="arguments" label="业务参数（JSON 对象）"
            rules={[{ required: true, message: "请输入参数对象" }]}>
            <Input.TextArea rows={8} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}