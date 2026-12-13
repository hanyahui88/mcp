"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Space, Table, Tag, Typography, App } from "antd";
import { ApiClientError, apiGet, apiPost } from "@/lib/api-client";

interface TaskRow {
  id: string; status: string; toolId: string; errorCode: string | null;
  scheduledAt: string; createdAt: string;
}
const COLORS: Record<string, string> = {
  succeeded: "green", failed: "red", running: "blue", queued: "gold",
  cancelled: "default", expired: "default"
};

/** 当前租户异步任务列表与取消。 */
export function TasksView() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<TaskRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setRows((await apiGet<{ items: TaskRow[] }>("/api/v1/tasks?limit=100")).items); setError(null); }
    catch (cause) { setError(cause instanceof ApiClientError ? cause.message : "任务加载失败"); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const cancel = async (taskId: string) => {
    try { await apiPost(`/api/v1/tasks/${taskId}/cancel`); message.success("任务已取消"); await load(); }
    catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "取消失败"); }
  };

  return (
    <div>
      <Typography.Title level={2}>任务</Typography.Title>
      {error ? <Alert type="error" showIcon title={error} /> : null}
      <Table<TaskRow> rowKey="id" dataSource={rows} pagination={{ pageSize: 20 }}
        columns={[
          { title: "任务", dataIndex: "id", ellipsis: true },
          { title: "状态", dataIndex: "status", render: (value: string) =>
            <Tag color={COLORS[value] ?? "default"}>{value}</Tag> },
          { title: "错误码", dataIndex: "errorCode", render: (value: string | null) => value ?? "—" },
          { title: "计划时间", dataIndex: "scheduledAt", render: (value: string) => new Date(value).toLocaleString() },
          { title: "操作", render: (_, row) => row.status === "queued" ? (
            <Space><Button size="small" danger onClick={() => void cancel(row.id)}>取消</Button></Space>
          ) : null }
        ]} />
    </div>
  );
}