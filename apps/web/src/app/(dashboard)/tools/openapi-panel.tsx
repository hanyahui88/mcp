"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Checkbox, Form, Input, Radio, Select, Space, Table, Tag, Typography, App } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";

type ImportStatus = "queued" | "processing" | "succeeded" | "failed" | "cancelled";
interface OpenApiCandidate {
  operationId: string; method: string; path: string; summary: string;
  tags: string[]; riskLevel: "low" | "medium" | "high";
  supported: boolean; unsupportedReason?: string;
}
interface ImportRecord {
  importId: string; status: ImportStatus; title?: string; version?: string;
  errorCode?: string | null; errorMessage?: string | null;
}

/** OpenAPI 导入：候选筛选/选择、进度跟踪和 Draft 生成；绝不自动发布。 */
export function OpenApiPanel() {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [record, setRecord] = useState<ImportRecord | null>(null);
  const [candidates, setCandidates] = useState<OpenApiCandidate[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [keyword, setKeyword] = useState("");
  const [supportFilter, setSupportFilter] = useState<"all" | "supported" | "unsupported">("supported");
  const [busy, setBusy] = useState(false);
  const [pollError, setPollError] = useState<string | null>(null);

  const loadCandidates = useCallback(async (importId: string) => {
    const data = await apiGet<{ candidates: OpenApiCandidate[] }>(`/api/v1/openapi/imports/${importId}/candidates`);
    setCandidates(data.candidates);
    setSelected(data.candidates.filter((candidate) => candidate.supported).map((candidate) => candidate.operationId));
  }, []);

  const importId = record?.importId;
  const importStatus = record?.status;
  useEffect(() => {
    if (!importId || !importStatus || !["queued", "processing"].includes(importStatus)) return;
    const timer = setInterval(async () => {
      try {
        const next = await apiGet<ImportRecord>(`/api/v1/openapi/imports/${importId}`);
        setRecord(next);
        setPollError(null);
        if (next.status === "succeeded") {
          try { await loadCandidates(next.importId); }
          catch (cause) { setPollError(cause instanceof ApiClientError ? cause.message : "候选 API 加载失败"); }
        }
      } catch (cause) {
        setPollError(cause instanceof ApiClientError ? cause.message : "导入状态查询失败，将自动重试");
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [importId, importStatus, loadCandidates]);

  const visibleCandidates = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return candidates.filter((candidate) => {
      const supportMatches = supportFilter === "all" ||
        (supportFilter === "supported" ? candidate.supported : !candidate.supported);
      const queryMatches = !query || [
        candidate.operationId, candidate.method, candidate.path, candidate.summary, ...candidate.tags
      ].join(" ").toLowerCase().includes(query);
      return supportMatches && queryMatches;
    });
  }, [candidates, keyword, supportFilter]);

  const create = async () => {
    try {
      const values = await form.validateFields();
      setBusy(true);
      const body = values.sourceMode === "url"
        ? { sourceUrl: values.sourceUrl, options: { namespace: values.namespace } }
        : { document: values.document, options: { namespace: values.namespace } };
      const created = await apiPost<ImportRecord>("/api/v1/openapi/imports", body);
      setRecord(created);
      setCandidates([]);
      setSelected([]);
      setPollError(null);
      message.success("导入任务已创建");
    } catch (cause) {
      message.error(cause instanceof ApiClientError ? cause.message : cause instanceof Error ? cause.message : "创建导入失败");
    } finally { setBusy(false); }
  };

  const cancel = async () => {
    if (!record) return;
    setBusy(true);
    try {
      await apiPost(`/api/v1/openapi/imports/${record.importId}/cancel`);
      setRecord({ ...record, status: "cancelled" });
      message.success("导入已取消");
    } catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "取消失败"); }
    finally { setBusy(false); }
  };

  const createDrafts = async () => {
    if (!record) return;
    setBusy(true);
    try {
      await apiPost(`/api/v1/openapi/imports/${record.importId}/selection`, { operationIds: selected });
      const data = await apiPost<{ drafts: Array<{ toolId: string; externalName: string }> }>(
        `/api/v1/openapi/imports/${record.importId}/drafts`
      );
      message.success(`已生成/复用 ${data.drafts.length} 个 Tool Draft；请在工具列表审核后发布`);
    } catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "生成 Draft 失败"); }
    finally { setBusy(false); }
  };

  const columns: ColumnsType<OpenApiCandidate> = [
    { title: "操作", dataIndex: "operationId", render: (value: string) => <Typography.Text code>{value}</Typography.Text> },
    { title: "请求", render: (_, row) => <Typography.Text code>{row.method} {row.path}</Typography.Text> },
    { title: "摘要", dataIndex: "summary", ellipsis: true },
    { title: "标签", dataIndex: "tags", render: (tags: string[]) => <Space wrap>{tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}</Space> },
    { title: "风险", dataIndex: "riskLevel", render: (value: string) =>
      <Tag color={value === "high" ? "red" : value === "medium" ? "orange" : "green"}>{value}</Tag> },
    { title: "支持状态", dataIndex: "supported", render: (supported: boolean, row) =>
      supported ? <Tag color="green">可生成 Draft</Tag> : <Typography.Text type="danger">{row.unsupportedReason ?? "当前不支持"}</Typography.Text> }
  ];

  const statusColor = record?.status === "succeeded" ? "green" :
    record?.status === "failed" ? "red" : record?.status === "cancelled" ? "default" : "blue";

  return <Card title="OpenAPI 导入">
    <Form form={form} layout="vertical" initialValues={{ sourceMode: "text" }}>
      <Form.Item name="sourceMode" label="来源">
        <Radio.Group options={[{ value: "text", label: "粘贴文档" }, { value: "url", label: "HTTPS URL" }]} />
      </Form.Item>
      <Form.Item noStyle shouldUpdate>
        {({ getFieldValue }) => getFieldValue("sourceMode") === "url" ? (
          <Form.Item name="sourceUrl" label="文档 URL" rules={[
            { required: true, type: "url" },
            { validator: (_, value) => !value || value.startsWith("https://") ? Promise.resolve() : Promise.reject(new Error("只允许 HTTPS URL")) }
          ]}>
            <Input placeholder="https://docs.example.com/openapi.json" />
          </Form.Item>
        ) : (
          <Form.Item name="document" label="OpenAPI 3.x JSON/YAML" rules={[{ required: true }]}>
            <Input.TextArea rows={6} maxLength={1024 * 1024} />
          </Form.Item>
        )}
      </Form.Item>
      <Space align="start" wrap>
        <Form.Item name="namespace" label="Tool Namespace" rules={[
          { required: true }, { pattern: /^[a-z][a-z0-9_-]{0,99}$/, message: "小写字母开头" }
        ]}>
          <Input placeholder="custom" style={{ width: 220 }} />
        </Form.Item>
        <Button type="primary" loading={busy} onClick={() => void create()} style={{ marginTop: 30 }}>创建导入</Button>
      </Space>
    </Form>

    {record ? <div style={{ marginTop: 16 }}>
      <Space wrap>
        <Typography.Text strong>任务 {record.importId}</Typography.Text>
        <Tag color={statusColor}>{record.status}</Tag>
        {record.title ? <Typography.Text>{record.title} {record.version ?? ""}</Typography.Text> : null}
        {["queued", "processing"].includes(record.status) ? <Button danger disabled={busy} onClick={() => void cancel()}>取消任务</Button> : null}
      </Space>
      {pollError ? <Alert type="warning" showIcon title={pollError} style={{ marginTop: 12 }} /> : null}
      {record.errorCode ? <Alert type="error" showIcon title={record.errorCode} description={record.errorMessage ?? "导入失败"} style={{ marginTop: 12 }} /> : null}
      {record.status === "succeeded" ? <>
        <Space style={{ margin: "16px 0" }} wrap>
          <Input.Search placeholder="按 operationId、路径、摘要或标签筛选" allowClear onChange={(event) => setKeyword(event.target.value)} style={{ width: 320 }} />
          <Select value={supportFilter} onChange={setSupportFilter} options={[
            { value: "supported", label: "仅显示可生成 Draft" },
            { value: "unsupported", label: "仅显示不支持项" },
            { value: "all", label: "显示全部候选" }
          ]} style={{ width: 190 }} />
          <Checkbox checked={selected.length === candidates.filter((item) => item.supported).length}
            indeterminate={selected.length > 0 && selected.length < candidates.filter((item) => item.supported).length}
            onChange={(event) => setSelected(event.target.checked
              ? candidates.filter((item) => item.supported).map((item) => item.operationId) : [])}>
            全选可支持项
          </Checkbox>
          <Typography.Text type="secondary">已选 {selected.length} / {candidates.filter((item) => item.supported).length} 个可支持候选</Typography.Text>
        </Space>
        <Table<OpenApiCandidate> rowKey="operationId" size="small" dataSource={visibleCandidates} columns={columns}
          pagination={{ pageSize: 8 }} rowSelection={{
            selectedRowKeys: selected,
            onChange: (keys) => setSelected(keys.map(String)),
            getCheckboxProps: (row) => ({ disabled: !row.supported })
          }} />
        <Alert type="info" showIcon title="导入只创建 Tool Draft，不会自动发布。"
          description="生成后请在上方工具列表打开 Draft，复核参数 Schema、连接和执行配置，再明确发布。" />
        <Button type="primary" loading={busy} disabled={selected.length === 0} onClick={() => void createDrafts()} style={{ marginTop: 12 }}>
          为所选候选生成 Draft
        </Button>
      </> : null}
    </div> : null}
  </Card>;
}
