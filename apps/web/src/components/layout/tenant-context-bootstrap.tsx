"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Alert, Button, Spin } from "antd";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ApiClientError, apiPost } from "@/lib/api-client";

type BootstrapState = "loading" | "ready" | "empty" | "error";

/** 在渲染租户业务页面前完成默认租户 Cookie 初始化，避免页面请求抢先返回 TENANT_NOT_SELECTED。 */
export function TenantContextBootstrap({ children }: { readonly children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [state, setState] = useState<BootstrapState>("loading");
  const [error, setError] = useState("租户上下文初始化失败");

  const initialize = useCallback(async () => {
    setState("loading");
    try {
      const result = await apiPost<{ selected: boolean; initialized?: boolean }>("/api/v1/tenant-context");
      if (result.initialized) router.refresh();
      setState(result.selected ? "ready" : "empty");
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : "租户上下文初始化失败");
      setState("error");
    }
  }, [router]);

  useEffect(() => {
    if (!pathname) return;
    void initialize();
  }, [initialize, pathname]);

  if (state === "loading") {
    return <Spin description="正在初始化租户上下文…"><div style={{ minHeight: 120 }} /></Spin>;
  }

  if (state === "error") {
    return <Alert
      type="error"
      showIcon
      title={error}
      action={<Button onClick={() => void initialize()}>重试</Button>}
    />;
  }

  if (state === "empty" && pathname !== "/tenants") {
    return <Alert
      type="info"
      showIcon
      title="当前账号尚未加入租户"
      description="请先创建租户或通过邀请加入已有租户，再使用连接、工具等租户功能。"
      action={<Link href="/tenants"><Button type="primary">前往租户管理</Button></Link>}
    />;
  }

  return <>{children}</>;
}
