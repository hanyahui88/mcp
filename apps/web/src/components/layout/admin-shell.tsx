"use client";

import {
  ApiOutlined, AppstoreOutlined, AuditOutlined, BarChartOutlined, CloudServerOutlined,
  SettingOutlined, LogoutOutlined, RobotOutlined, SafetyCertificateOutlined,
  TeamOutlined, ToolOutlined
} from "@ant-design/icons";
import { Button, Layout, Menu, Space, Tag, Typography } from "antd";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { activeNavigationKey, type NavigationItem, type NavigationKey } from "@/modules/authorization/navigation";
import { TenantContextBootstrap } from "./tenant-context-bootstrap";

const ICONS: Record<NavigationKey, ReactNode> = {
  dashboard: <AppstoreOutlined />,
  tenants: <TeamOutlined />,
  connections: <SettingOutlined />,
  providers: <RobotOutlined />,
  tools: <ToolOutlined />,
  skills: <SafetyCertificateOutlined />,
  tasks: <CloudServerOutlined />,
  "mcp-clients": <ApiOutlined />,
  audit: <AuditOutlined />,
  usage: <BarChartOutlined />
};

export interface AdminShellProps {
  readonly items: readonly NavigationItem[];
  readonly user: { readonly displayName: string; readonly email: string | null };
  readonly tenant: { readonly name: string; readonly role: string } | null;
  readonly children: ReactNode;
}

/** 受保护管理端外壳；导航过滤只用于体验，服务端仍逐请求授权。 */
export function AdminShell({ items, user, tenant, children }: AdminShellProps) {
  const pathname = usePathname();
  const selected = activeNavigationKey(pathname);
  return (
    <Layout style={{ minHeight: "100vh" }}>
      <a className="skip-link" href="#main-content">跳到主要内容</a>
      <Layout.Sider
        theme="light" width={240} breakpoint="lg" collapsible collapsedWidth={0}
        style={{ borderRight: "1px solid #e6e8ef" }}
      >
        <div className="admin-brand">MCP SaaS</div>
        <Menu
          mode="inline"
          selectedKeys={selected ? [selected] : []}
          items={items.map((item) => ({
            key: item.key,
            icon: ICONS[item.key],
            label: <Link href={item.href}>{item.label}</Link>
          }))}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header className="admin-header">
          <Space size="middle" wrap>
            <Typography.Text strong>{user.displayName || "当前用户"}</Typography.Text>
            {tenant ? (
              <Tag color="blue">{tenant.name} · {tenant.role}</Tag>
            ) : (
              <Tag>未选择租户</Tag>
            )}
          </Space>
          <form action="/api/auth/logout" method="post">
            <Button htmlType="submit" icon={<LogoutOutlined />}>退出</Button>
          </form>
        </Layout.Header>
        <Layout.Content id="main-content" className="admin-content" tabIndex={-1}>
          <TenantContextBootstrap>{children}</TenantContextBootstrap>
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
