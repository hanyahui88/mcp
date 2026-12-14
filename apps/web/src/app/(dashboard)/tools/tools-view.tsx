"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Form, Input, Modal, Select, Space, Table, Tag, Typography, App } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ApiClientError, apiGet, apiPatch, apiPost } from "@/lib/api-client";
import { OpenApiPanel } from "./openapi-panel";

interface ToolRow {
  id: string;
  namespace: string;
  internalName: string;
  externalName: string;
  description: string;
  riskLevel: "low" | "medium" | "high";
  status: "draft" | "published" | "disabled" | "deprecated";
  managed: boolean;
  connectionId: string | null;
}
interface ToolVersion {
  id: string;
  version: number;
  inputSchema: Record<string, unknown>;
  executionConfig: Record<string, unknown>;
  responseMapping: Record<string, unknown> | null;
  confirmationPolicy: Record<string, unknown>;
  idempotencyPolicy: Record<string, unknown>;
  createdAt?: string;
}
interface ToolDetail { tool: ToolRow; versions: ToolVersion[] }
interface ToolFormValues {
  namespace: string; internalName: string; externalName: string; description: string;
  riskLevel: "low" | "medium" | "high"; connectionId: string;
  inputSchema: string; executionConfig: string; responseMapping: string;
  confirmationPolicy: string; idempotencyPolicy: string;
}
const DEFAULT_FORM: ToolFormValues = {
  namespace: "custom", internalName: "", externalName: "", description: "", riskLevel: "low",
  connectionId: "", inputSchema: JSON.stringify({ type: "object", properties: {}, additionalProperties: false }, null, 2),
  executionConfig: JSON.stringify({ method: "GET", path: "/" }, null, 2),
  responseMapping: "null", confirmationPolicy: JSON.stringify({ required: false }, null, 2),
  idempotencyPolicy: JSON.stringify({ enabled: false }, null, 2)
};
function pretty(value: unknown) { return JSON.stringify(value ?? null, null, 2); }
function parseJson(value: string, label: string) {
  try { return JSON.parse(value) as unknown; }
  catch { throw new Error(`${label} 必须是合法 JSON`); }
}
function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : fallback;
}

/** Tool 管理页：Draft 维护、发布生命周期、版本回滚与受控测试。 */
export function ToolsView() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<ToolRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ToolRow | null | undefined>(undefined);
  const [versions, setVersions] = useState<ToolVersion[]>([]);
  const [historyTarget, setHistoryTarget] = useState<ToolRow | null>(null);
  const [testing, setTesting] = useState<ToolRow | null>(null);
  const [testArguments, setTestArguments] = useState("{}");
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm<ToolFormValues>();

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ tenantTools: ToolRow[]; discoverableTools: ToolRow[] }>("/api/v1/tools");
      const merged = new Map<string, ToolRow>();
      for (const row of data.tenantTools ?? []) merged.set(row.id, { ...row, managed: true });
      for (const row of data.discoverableTools ?? []) {
        if (!merged.has(row.id)) merged.set(row.id, { ...row, managed: false });
      }
      setRows([...merged.values()]);
      setError(null);
    } catch (cause) { setError(errorMessage(cause, "工具加载失败")); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const openEditor = async (row?: ToolRow) => {
    setBusy(true);
    try {
      if (!row) {
        form.setFieldsValue(DEFAULT_FORM);
        setEditing(null);
        return;
      }
      const detail = await apiGet<ToolDetail>(`/api/v1/tools/${row.id}`);
      const latest = [...detail.versions].sort((a, b) => b.version - a.version)[0];
      if (!latest) throw new Error("工具版本不存在");
      form.setFieldsValue({
        namespace: row.namespace, internalName: row.internalName, externalName: row.externalName,
        description: row.description, riskLevel: row.riskLevel, connectionId: row.connectionId ?? "",
        inputSchema: pretty(latest.inputSchema), executionConfig: pretty(latest.executionConfig),
        responseMapping: pretty(latest.responseMapping), confirmationPolicy: pretty(latest.confirmationPolicy),
        idempotencyPolicy: pretty(latest.idempotencyPolicy)
      });
      setEditing(row);
    } catch (cause) { message.error(errorMessage(cause, "读取工具详情失败")); }
    finally { setBusy(false); }
  };

  const saveDraft = async () => {
    if (busy) return;
    try {
      const values = await form.validateFields();
      const payload = {
        namespace: values.namespace, internalName: values.internalName, externalName: values.externalName,
        description: values.description, riskLevel: values.riskLevel,
        connectionId: values.connectionId.trim() || null,
        inputSchema: parseJson(values.inputSchema, "参数 Schema"),
        executionConfig: parseJson(values.executionConfig, "执行配置"),
        responseMapping: parseJson(values.responseMapping, "响应映射"),
        confirmationPolicy: parseJson(values.confirmationPolicy, "确认策略"),
        idempotencyPolicy: parseJson(values.idempotencyPolicy, "幂等策略")
      };
      setBusy(true);
      if (editing) await apiPatch(`/api/v1/tools/${editing.id}`, payload);
      else await apiPost("/api/v1/tools", payload);
      message.success(editing ? "Draft 已保存，新版本已追加" : "Tool Draft 已创建");
      setEditing(undefined);
      await load();
    } catch (cause) { message.error(errorMessage(cause, "保存 Draft 失败")); }
    finally { setBusy(false); }
  };

  const loadHistory = async (row: ToolRow) => {
    setBusy(true);
    try {
      const detail = await apiGet<ToolDetail>(`/api/v1/tools/${row.id}`);
      setVersions([...detail.versions].sort((a, b) => b.version - a.version));
      setHistoryTarget(row);
    } catch (cause) { message.error(errorMessage(cause, "版本历史加载失败")); }
    finally { setBusy(false); }
  };

  const publish = (row: ToolRow) => {
    void apiGet<ToolDetail>(`/api/v1/tools/${row.id}`).then((detail) => {
      const latest = [...detail.versions].sort((a, b) => b.version - a.version)[0];
      if (!latest) throw new Error("没有可发布的版本");
      Modal.confirm({
        title: "确认发布 Tool",
        content: <div>
          <p>工具：{row.namespace}.{row.externalName}</p>
          <p>版本：v{latest.version}</p>
          <p>风险等级：{row.riskLevel}</p>
          <p>确认策略：{latest.confirmationPolicy.required === true ? "执行前需要用户确认" : "未要求额外确认"}</p>
          <p>发布后将进入当前租户的可发现工具集合；业务系统仍负责最终业务授权。</p>
        </div>,
        okText: "确认发布",
        onOk: async () => {
          await apiPost(`/api/v1/tools/${row.id}/publish`, { versionId: latest.id });
          message.success("工具已发布");
          await load();
        }
      });
    }).catch((cause) => message.error(errorMessage(cause, "读取发布版本失败")));
  };

  const disable = (row: ToolRow) => Modal.confirm({
    title: "确认禁用工具",
    content: `禁用 ${row.namespace}.${row.externalName} 后，将撤销当前发布记录并停止工具发现。`,
    okText: "确认禁用", okButtonProps: { danger: true },
    onOk: async () => {
      await apiPost(`/api/v1/tools/${row.id}/disable`);
      message.success("工具已禁用");
      await load();
    }
  });

  const rollback = async (version: ToolVersion) => {
    if (!historyTarget) return;
    Modal.confirm({
      title: `回滚并重新发布 v${version.version}？`,
      content: "系统不会改写历史版本，而是将所选快照作为新的发布记录重新发布。",
      okText: "确认回滚",
      onOk: async () => {
        await apiPost(`/api/v1/tools/${historyTarget.id}/rollback`, { versionId: version.id });
        message.success(`已重新发布历史版本 v${version.version}`);
        setHistoryTarget(null);
        await load();
      }
    });
  };

  const test = async () => {
    if (!testing) return;
    try {
      const args = parseJson(testArguments, "测试参数");
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("测试参数必须是 JSON 对象");
      setBusy(true);
      const data = await apiPost<{ result: unknown }>(`/api/v1/tools/${testing.id}/test`, { arguments: args });
      Modal.info({ title: "测试结果", width: 760, content: <pre style={{ whiteSpace: "pre-wrap", maxHeight: 520, overflow: "auto" }}>{pretty(data.result)}</pre> });
      message.success("测试执行完成");
    } catch (cause) { message.error(errorMessage(cause, "测试失败")); }
    finally { setBusy(false); }
  };

  const columns: ColumnsType<ToolRow> = [
    { title: "工具", render: (_, row) => `${row.namespace}.${row.externalName}` },
    { title: "描述", dataIndex: "description", ellipsis: true },
    { title: "风险", dataIndex: "riskLevel", render: (value: string) =>
      <Tag color={value === "high" ? "red" : value === "medium" ? "orange" : "green"}>{value}</Tag> },
    { title: "状态", dataIndex: "status", render: (value: string) =>
      <Tag color={value === "published" ? "green" : value === "disabled" ? "red" : "default"}>{value}</Tag> },
    { title: "操作", render: (_, row) => <Space wrap>
      {row.managed && row.status === "draft" ? <Button size="small" onClick={() => void openEditor(row)}>编辑</Button> : null}
      {row.managed && (row.status === "draft" || row.status === "disabled") ? <Button size="small" type="primary" onClick={() => publish(row)}>发布</Button> : null}
      {row.managed && row.status === "published" ? <Button size="small" danger onClick={() => disable(row)}>禁用</Button> : null}
      {row.status === "published" ? <Button size="small" onClick={() => { setTesting(row); setTestArguments("{}"); }}>测试</Button> : null}
      <Button size="small" onClick={() => void loadHistory(row)}>版本</Button>
    </Space> }
  ];

  return <div>
    <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 16 }} wrap>
      <Typography.Title level={2} style={{ margin: 0 }}>工具与 OpenAPI</Typography.Title>
      <Button type="primary" onClick={() => void openEditor()}>新建 Tool Draft</Button>
    </Space>
    {error ? <Alert type="error" showIcon title={error} /> : null}
    <Table<ToolRow> rowKey="id" dataSource={rows} columns={columns} loading={busy} pagination={{ pageSize: 20 }} />
    <OpenApiPanel />
    <Modal title={editing ? `编辑 Draft · ${editing.namespace}.${editing.externalName}` : "新建 Tool Draft"}
      open={editing !== undefined} onOk={() => void saveDraft()} confirmLoading={busy} onCancel={() => setEditing(undefined)}
      width={900} destroyOnHidden>
      <Alert type="info" showIcon title="安全边界" description="Base URL 与认证 Header 来自服务端业务连接配置，不在 Tool 参数中配置，也不能由模型覆盖。" style={{ marginBottom: 16 }} />
      <Form form={form} layout="vertical">
        <Space style={{ display: "flex" }} align="start">
          <Form.Item name="namespace" label="Namespace" rules={[{ required: true }, { pattern: /^[a-z][a-z0-9_-]{0,99}$/ }]} style={{ flex: 1 }}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="internalName" label="内部名称" rules={[{ required: true }, { pattern: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/ }]} style={{ flex: 1 }}>
            <Input maxLength={160} />
          </Form.Item>
          <Form.Item name="externalName" label="外部名称" rules={[{ required: true }, { pattern: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/ }]} style={{ flex: 1 }}>
            <Input maxLength={160} />
          </Form.Item>
        </Space>
        <Form.Item name="description" label="描述" rules={[{ required: true }, { max: 2000 }]}><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
        <Space style={{ display: "flex" }} align="start">
          <Form.Item name="riskLevel" label="风险等级" rules={[{ required: true }]} style={{ width: 180 }}>
            <Select options={["low", "medium", "high"].map((value) => ({ value, label: value }))} />
          </Form.Item>
          <Form.Item name="connectionId" label="业务连接 ID（可选）" style={{ flex: 1 }}>
            <Input placeholder="UUID；留空时使用 executionConfig.connectionId（如有）" />
          </Form.Item>
        </Space>
        {([
          ["inputSchema", "参数 JSON Schema"],
          ["executionConfig", "执行配置（仅允许 method/path/connectionId/timeoutMs/maxResponseBytes/contentType）"],
          ["responseMapping", "响应映射（JSON 或 null）"],
          ["confirmationPolicy", "确认策略"],
          ["idempotencyPolicy", "幂等策略"]
        ] as const).map(([name, label]) => <Form.Item key={name} name={name} label={label} rules={[{ required: true }]}>
          <Input.TextArea rows={name === "inputSchema" || name === "executionConfig" ? 7 : 3} spellCheck={false} />
        </Form.Item>)}
      </Form>
    </Modal>
    <Modal title={historyTarget ? `版本历史 · ${historyTarget.namespace}.${historyTarget.externalName}` : "版本历史"}
      open={Boolean(historyTarget)} onCancel={() => setHistoryTarget(null)} footer={null} width={820}>
      <Table<ToolVersion> rowKey="id" dataSource={versions} pagination={false} size="small"
        columns={[
          { title: "版本", dataIndex: "version", render: (value: number) => `v${value}` },
          { title: "创建时间", dataIndex: "createdAt", render: (value?: string) => value ? new Date(value).toLocaleString() : "—" },
          { title: "参数 Schema", render: (_, row) => <Typography.Text code>{JSON.stringify(row.inputSchema).slice(0, 90)}</Typography.Text> },
          { title: "操作", render: (_, row) => historyTarget?.managed ? <Button size="small" type="primary" onClick={() => void rollback(row)}>回滚并发布</Button> : <Typography.Text type="secondary">公共工具由平台维护</Typography.Text> }
        ]} />
    </Modal>
    <Modal title={testing ? `测试工具 · ${testing.namespace}.${testing.externalName}` : "测试工具"}
      open={Boolean(testing)} onOk={() => void test()} confirmLoading={busy} onCancel={() => setTesting(null)} width={700}>
      <Typography.Paragraph type="secondary">只对已发布工具开放受控测试；执行时仍由 ToolExecutionService 重新授权。</Typography.Paragraph>
      <Input.TextArea value={testArguments} onChange={(event) => setTestArguments(event.target.value)} rows={10} spellCheck={false} />
    </Modal>
  </div>;
}
