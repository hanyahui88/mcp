"use client";

import { Form, Input, InputNumber, Modal, Select, App } from "antd";
import { ApiClientError, apiPatch, apiPost } from "@/lib/api-client";

export interface ConnectionInput {
  name: string;
  systemType: "rest" | "openapi" | "adapter";
  environment: "production" | "staging" | "development";
  baseUrl: string;
  authType: "none" | "bearer" | "api_key" | "basic" | "oauth2" | "custom";
  fallbackPolicy: "user_only" | "user_then_tenant_shared";
  timeoutMs: number;
}

interface Props {
  connection: (ConnectionInput & { id: string; configVersion: number }) | null;
  onClose: () => void;
  onSaved: () => void;
}

/** 连接创建/编辑表单；Base URL 与认证方式只保存在服务端配置中。 */
export function ConnectionForm({ connection, onClose, onSaved }: Props) {
  const { message } = App.useApp();
  const [form] = Form.useForm<ConnectionInput>();

  const submit = async () => {
    const values = await form.validateFields();
    try {
      if (connection) {
        await apiPatch(`/api/v1/connections/${connection.id}`, {
          ...values, configVersion: connection.configVersion
        });
        message.success("连接已更新");
      } else {
        await apiPost("/api/v1/connections", values);
        message.success("连接已创建");
      }
      onSaved();
    } catch (cause) {
      message.error(cause instanceof ApiClientError ? cause.message : "保存失败");
    }
  };

  return (
    <Modal
      title={connection ? "编辑连接" : "新建连接"}
      open
      onOk={() => void submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={connection ?? {
          systemType: "rest", environment: "production",
          authType: "bearer", fallbackPolicy: "user_only", timeoutMs: 10000
        }}
      >
        <Form.Item name="name" label="名称" rules={[{ required: true, message: "请输入名称" }]}>
          <Input maxLength={160} />
        </Form.Item>
        <Form.Item name="systemType" label="系统类型" rules={[{ required: true }]}>
          <Select options={[{ value: "rest" }, { value: "openapi" }, { value: "adapter" }]} />
        </Form.Item>
        <Form.Item name="environment" label="环境" rules={[{ required: true }]}>
          <Select options={[{ value: "production" }, { value: "staging" }, { value: "development" }]} />
        </Form.Item>
        <Form.Item name="baseUrl" label="Base URL" rules={[
          { required: true, message: "请输入 HTTPS Base URL" },
          { type: "url", message: "必须是合法 URL" }
        ]}>
          <Input placeholder="https://crm.example.com" />
        </Form.Item>
        <Form.Item name="authType" label="认证方式" rules={[{ required: true }]}>
          <Select options={["none", "bearer", "api_key", "basic", "oauth2", "custom"]
            .map((value) => ({ value }))} />
        </Form.Item>
        <Form.Item name="fallbackPolicy" label="凭证回退策略">
          <Select options={[
            { value: "user_only", label: "仅个人凭证" },
            { value: "user_then_tenant_shared", label: "个人不存在时使用共享凭证" }
          ]} />
        </Form.Item>
        <Form.Item name="timeoutMs" label="超时（毫秒）">
          <InputNumber min={250} max={60000} style={{ width: "100%" }} />
        </Form.Item>
      </Form>
    </Modal>
  );
}