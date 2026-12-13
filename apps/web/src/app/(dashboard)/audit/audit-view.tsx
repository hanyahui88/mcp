"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Select, Space, Table, Tag, Typography, message } from "antd";
import { ApiClientError, apiGet } from "@/lib/api-client";

interface AuditRow {
  id: string; actorType: string; actorUserId: string | null; action: string;
  resourceType: string; resourceId: string | null; outcome: string;
  requestId: string | null; createdAt: string;
}

/** 租户审计查询；仅 Owner/Admin 可读取，服务端强制租户隔离。 */
export function AuditView() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState({ action: "", resourceType: "", outcome: "" });
  const sequence = useRef(0);

  const load = useCallback(async () => {
    const current = ++sequence.current;
    const query = new URLSearchParams({ limit: "200" });
    for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
    try {
      const data = await apiGet<{ items: AuditRow[] }>(`/api/v1/audit-logs?${query}`);
      if (current !== sequence.current) return; // 忽略已过期的筛选响应
      setRows(data.items);
      setError(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      setError(cause instanceof ApiClientError ? cause.message : "审计加载失败");
    }
  }, [filters]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 300);
    return () => clearTimeout(timer);
  }, [load]);

  return (
    <div>
      <Typography.Title level={2}>审计</Typography.Title>
      <Space wrap style={{ marginBottom: 16 }}>
        <Input placeholder="动作（action）" value={filters.action}
          onChange={(event) => setFilters((value) => ({ ...value, action: event.target.value }))} style={{ width: 220 }} />
        <Input placeholder="资源类型" value={filters.resourceType}
          onChange={(event) => setFilters((value) => ({ ...value, resourceType: event.target.value }))} style={{ width: 180 }} />
        <Select placeholder="结果" allowClear style={{ width: 140 }} value={filters.outcome || undefined}
          onChange={(value) => setFilters((state) => ({ ...state, outcome: value ?? "" }))}
          options={["success", "denied", "failure"].map((value) => ({ value }))} />
        <Button onClick={() => void load()}>刷新</Button>
      </Space>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Table<AuditRow> rowKey="id" dataSource={rows} size="small" pagination={{ pageSize: 20 }}
        columns={[
          { title: "时间", dataIndex: "createdAt", render: (value: string) => new Date(value).toLocaleString() },
          { title: "动作", dataIndex: "action" },
          { title: "资源", dataIndex: "resourceType" },
          { title: "结果", dataIndex: "outcome", render: (value: string) =>
            <Tag color={value === "success" ? "green" : value === "denied" ? "red" : "orange"}>{value}</Tag> },
          { title: "请求", dataIndex: "requestId", ellipsis: true },
          { title: "操作者", dataIndex: "actorType" }
        ]} />
      {!rows.length && !error ? <Typography.Text type="secondary">没有匹配的审计记录。</Typography.Text> : null}
    </div>
  );
}