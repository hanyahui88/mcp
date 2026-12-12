"use client";

import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import type { ReactNode } from "react";

/** 管理端主题与 Ant Design 上下文；颜色/圆角集中为设计 Token。 */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: "#1f6feb",
          colorInfo: "#1f6feb",
          borderRadius: 8,
          colorBgLayout: "#f5f7fb"
        }
      }}
    >
      <AntApp>{children}</AntApp>
    </ConfigProvider>
  );
}
