"use client";

import { Card, Col, Row, Statistic, Tag, Typography } from "antd";

export interface DashboardViewProps {
  readonly displayName: string;
  readonly tenantName: string | null;
  readonly role: string | null;
  readonly tenantCount: number;
}

const QUICK_LINKS = [
  { href: "/connections", title: "业务连接", description: "维护业务系统、环境与连接测试。" },
  { href: "/providers", title: "模型 Provider", description: "配置 BYOK 模型与个人/共享凭证。" },
  { href: "/tools", title: "工具与 OpenAPI", description: "编辑、测试、发布和回滚工具。" },
  { href: "/skills", title: "Skills", description: "维护平台/租户 Skill 版本。" }
] as const;

export function DashboardView({ displayName, tenantName, role, tenantCount }: DashboardViewProps) {
  return (
    <div>
      <Typography.Title level={2}>概览</Typography.Title>
      <Typography.Paragraph type="secondary">
        欢迎，{displayName || "当前用户"}。所有操作仍由服务端按当前租户成员关系重新授权。
      </Typography.Paragraph>
      <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
        <Col xs={24} sm={12} lg={8}>
          <Card><Statistic title="当前租户" value={tenantName ?? "未选择"} /></Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card><Statistic title="我的租户" value={tenantCount} suffix="个" /></Card>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <Card>
            <Typography.Text type="secondary">当前角色</Typography.Text>
            <div style={{ marginTop: 8 }}>
              {role ? <Tag color="blue">{role}</Tag> : <Tag>无成员关系</Tag>}
            </div>
          </Card>
        </Col>
      </Row>
      <Typography.Title level={3}>快捷入口</Typography.Title>
      <Row gutter={[16, 16]}>
        {QUICK_LINKS.map((item) => (
          <Col xs={24} md={12} key={item.href}>
            <Card hoverable title={<a href={item.href}>{item.title}</a>}>
              <Typography.Text type="secondary">{item.description}</Typography.Text>
            </Card>
          </Col>
        ))}
      </Row>
    </div>
  );
}
