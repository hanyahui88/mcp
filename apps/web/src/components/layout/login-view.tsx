"use client";

import { Button, Card, Result, Space, Typography } from "antd";

export function LoginView({ error }: { error: boolean }) {
  return (
    <main className="login-page">
      <Card style={{ maxWidth: 520, width: "100%" }}>
        {error ? (
          <Result
            status="warning"
            title="登录未完成"
            subTitle="请稍后重试，或联系管理员检查身份提供方配置。"
            extra={<Button type="primary" href="/api/auth/login">重新登录</Button>}
          />
        ) : (
          <Space direction="vertical" size="large" style={{ width: "100%" }}>
            <div>
              <Typography.Title level={2} style={{ marginBottom: 8 }}>登录 MCP SaaS</Typography.Title>
              <Typography.Paragraph type="secondary">
                使用组织配置的身份提供方安全登录。平台不会在浏览器中保存访问令牌。
              </Typography.Paragraph>
            </div>
            <Button type="primary" size="large" block href="/api/auth/login">使用身份提供方登录</Button>
          </Space>
        )}
      </Card>
    </main>
  );
}
