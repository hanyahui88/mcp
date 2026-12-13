"use client";

import { useEffect, useState } from "react";
import { Button, Card, Form, Input, Radio, Space, Tag, Typography, App } from "antd";
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";

interface ImportRecord {
  importId: string; status: string;
  result?: { candidates?: unknown[]; drafts?: unknown[] };
  errorCode?: string | null; errorMessage?: string | null;
}

/** OpenAPI 导入：创建异步任务、轮询状态、生成审核用 Draft（绝不自动发布）。 */
export function OpenApiPanel() {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [record, setRecord] = useState<ImportRecord | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!record || !["queued", "processing"].includes(record.status)) return;
    const timer = setInterval(async () => {
      try {
        setRecord(await apiGet<ImportRecord>(`/api/v1/openapi/imports/${record.importId}`));
      } catch { /* 轮询失败保留上一次状态，下一次继续 */ }
    }, 3000);
    return () => clearInterval(timer);
  }, [record]);

  const create = async () => {
    const values = await form.validateFields();
    setBusy(true);
    try {
      const body = values.sourceMode === "url"
        ? { sourceUrl: values.sourceUrl, options: { namespace: values.namespace } }
        : { document: values.document, options: { namespace: values.namespace } };
      const created = await apiPost<{ importId: string; status: string }>("/api/v1/openapi/imports", body);
      setRecord(created);
      message.success("导入任务已创建");
    } catch (cause) {
      message.error(cause instanceof ApiClientError ? cause.message : "创建导入失败");
    } finally { setBusy(false); }
  };

  const createDrafts = async () => {
    if (!record) return;
    setBusy(true);
    try {
      const data = await apiPost<{ drafts: unknown[] }>(`/api/v1/openapi/imports/${record.importId}/drafts`);
      message.success(`已生成/复用 ${data.drafts.length} 个 Tool Draft`);
    } catch (cause) {
      message.error(cause instanceof ApiClientError ? cause.message : "生成 Draft 失败");
    } finally { setBusy(false); }
  };

  const cancel = async () => {
    if (!record) return;
    try {
      await apiPost(`/api/v1/openapi/imports/${record.importId}/cancel`);
      setRecord({ ...record, status: "cancelled" });
      message.success("导入已取消");
    } catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "取消失败"); }
  };

  const status = record?.status ?? "";
  return (
    <Card title="OpenAPI 导入">
      <Form form={form} layout="vertical" initialValues={{ sourceMode: "text" }}>
        <Form.Item name="sourceMode" label="来源">
          <Radio.Group options={[{ value: "text", label: "粘贴文档" }, { value: "url", label: "HTTPS URL" }]} />
        </Form.Item>
        <Form.Item noStyle shouldUpdate>
          {({ getFieldValue }) => getFieldValue("sourceMode") === "url" ? (
            <Form.Item name="sourceUrl" label="文档 URL" rules={[{ required: true, type: "url" }]}>
              <Input placeholder="https://docs.example.com/openapi.json" />
            </Form.Item>
          ) : (
            <Form.Item name="document" label="OpenAPI 3.x JSON/YAML" rules={[{ required: true }]}>
              <Input.TextArea rows={6} maxLength={1024 * 1024} />
            </Form.Item>
          )}
        </Form.Item>
        <Space>
          <Form.Item name="namespace" rules={[
            { required: true }, { pattern: /^[a-z][a-z0-9_-]{0,99}$/, message: "小写字母开头" }
          ]}>
            <Input placeholder="Tool namespace" style={{ width: 220 }} />
          </Form.Item>
          <Button type="primary" loading={busy} onClick={() => void create()}>创建导入</Button>
        </Space>
      </Form>
      {record ? (
        <div style={{ marginTop: 16 }}>
          <Space wrap>
            <Typography.Text>状态：</Typography.Text>
            <Tag color={status === "succeeded" ? "green" : status === "failed" ? "red" : "blue"}>{status}</Tag>
            {record.result?.candidates ? <Typography.Text>候选 {record.result.candidates.length} 个</Typography.Text> : null}
            {status === "succeeded" ? <Button onClick={() => void createDrafts()} loading={busy}>生成 Draft</Button> : null}
            {["queued", "processing"].includes(status) ? <Button danger onClick={() => void cancel()}>取消</Button> : null}
          </Space>
          {record.errorCode ? <Typography.Paragraph type="danger">
            {record.errorCode}：{record.errorMessage}
          </Typography.Paragraph> : null}
        </div>
      ) : null}
    </Card>
  );
}