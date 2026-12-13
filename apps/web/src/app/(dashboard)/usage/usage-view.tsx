"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Table, Tabs, Typography } from "antd";
import { ApiClientError, apiGet } from "@/lib/api-client";

interface UsageRow {
  id: string; metric: string; quantity: number; unit: string;
  periodStart: string; periodEnd: string; sourceType: string;
}

const CATEGORIES = [
  { key: "summary", label: "汇总", path: "/api/v1/usage" },
  { key: "tools", label: "工具调用", path: "/api/v1/usage/tools" },
  { key: "models", label: "模型 Token", path: "/api/v1/usage/models" },
  { key: "storage", label: "存储", path: "/api/v1/usage/storage" }
] as const;

/** 租户用量统计；只读聚合事实，不包含业务凭证或上游正文。 */
export function UsageView() {
  const [active, setActive] = useState("summary");
  const [rows, setRows] = useState<UsageRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const category = CATEGORIES.find((item) => item.key === active) ?? CATEGORIES[0];
    try {
      setRows((await apiGet<{ items: UsageRow[] }>(category.path)).items);
      setError(null);
    } catch (cause) { setError(cause instanceof ApiClientError ? cause.message : "用量加载失败"); }
  }, [active]);
  useEffect(() => { void load(); }, [load]);

  return (
    <div>
      <Typography.Title level={2}>用量</Typography.Title>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Tabs activeKey={active} onChange={setActive}
        items={CATEGORIES.map((category) => ({ key: category.key, label: category.label }))} />
      <Table<UsageRow> rowKey="id" dataSource={rows} size="small" pagination={{ pageSize: 20 }}
        columns={[
          { title: "指标", dataIndex: "metric" },
          { title: "数量", dataIndex: "quantity" },
          { title: "单位", dataIndex: "unit" },
          { title: "开始", dataIndex: "periodStart", render: (value: string) => new Date(value).toLocaleString() },
          { title: "结束", dataIndex: "periodEnd", render: (value: string) => new Date(value).toLocaleString() },
          { title: "来源", dataIndex: "sourceType" }
        ]} />
      {!rows.length && !error ? <Typography.Text type="secondary">当前时间窗口没有用量记录。</Typography.Text> : null}
    </div>
  );
}