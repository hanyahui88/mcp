"use client";

import { Empty, Result, Skeleton, Space, Typography } from "antd";

export function LoadingState({ label = "正在加载…" }: { label?: string }) {
  return (
    <Space orientation="vertical" size="middle" style={{ width: "100%" }} aria-busy="true" aria-label={label}>
      <Typography.Text type="secondary">{label}</Typography.Text>
      <Skeleton active paragraph={{ rows: 4 }} />
    </Space>
  );
}

export function EmptyState({ title = "暂无数据", description }: { title?: string; description?: string }) {
  return <Empty description={description ?? title} />;
}

export function ErrorState({ title = "加载失败", description }: { title?: string; description?: string }) {
  return <Result status="error" title={title} subTitle={description ?? "请稍后重试或联系管理员。"} />;
}
