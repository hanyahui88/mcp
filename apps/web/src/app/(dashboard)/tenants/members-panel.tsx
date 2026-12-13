"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Form, Input, Modal, Popconfirm, Select, Space, Table, Tabs, Tag, App } from "antd";
import { ApiClientError, apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api-client";

interface TenantRef { tenantId: string; tenantName: string; role: "owner" | "admin" | "member" }
interface MemberRow {
  memberId: string; userId: string; displayName: string;
  role: "owner" | "admin" | "member"; status: string; joinedAt: string | null;
}
interface InvitationRow {
  id: string; email: string; role: "admin" | "member"; expiresAt: string;
  acceptedAt: string | null; revokedAt: string | null;
}

/** 成员、角色和邀请管理；角色变更仅 Owner，邀请权限由服务端再次校验。 */
export function MembersPanel({ tenant, onClose }: { tenant: TenantRef; onClose: () => void }) {
  const { message } = App.useApp();
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [inviteForm] = Form.useForm<{ email: string; role: "admin" | "member" }>();
  const manager = tenant.role === "owner" || tenant.role === "admin";

  const load = useCallback(async () => {
    setError(null);
    try {
      const [memberData, invitationData] = await Promise.all([
        apiGet<{ items: MemberRow[] }>(`/api/v1/tenants/${tenant.tenantId}/members`),
        manager
          ? apiGet<{ items: InvitationRow[] }>(`/api/v1/tenants/${tenant.tenantId}/invitations`)
          : Promise.resolve({ items: [] })
      ]);
      setMembers(memberData.items);
      setInvitations(invitationData.items);
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : "成员加载失败");
    }
  }, [tenant.tenantId, manager]);

  useEffect(() => { void load(); }, [load]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    try { await action(); message.success(success); await load(); }
    catch (cause) { message.error(cause instanceof ApiClientError ? cause.message : "操作失败"); }
  };

  return (
    <Modal title={`${tenant.tenantName} · 成员管理`} open width={860} footer={null} onCancel={onClose}>
      {error ? <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} /> : null}
      <Tabs
        items={[
          {
            key: "members",
            label: "成员",
            children: (
              <Table<MemberRow>
                rowKey="memberId"
                dataSource={members}
                pagination={false}
                size="small"
                columns={[
                  { title: "成员", dataIndex: "displayName" },
                  {
                    title: "角色", dataIndex: "role",
                    render: (role, row) => tenant.role === "owner" && role !== "owner" ? (
                      <Select
                        size="small" value={role} style={{ width: 110 }}
                        options={[{ value: "admin" }, { value: "member" }]}
                        onChange={(next) => void run(() => apiPatch(
                          `/api/v1/tenants/${tenant.tenantId}/members/${row.memberId}`, { role: next }
                        ), "角色已更新")}
                      />
                    ) : <Tag>{role}</Tag>
                  },
                  { title: "加入时间", dataIndex: "joinedAt", render: (value: string | null) => value ? new Date(value).toLocaleString() : "—" },
                  {
                    title: "操作",
                    render: (_, row) => manager && row.role !== "owner" ? (
                      <Popconfirm title="移除该成员？" onConfirm={() => void run(
                        () => apiDelete(`/api/v1/tenants/${tenant.tenantId}/members/${row.memberId}`), "成员已移除")}>
                        <Button danger size="small">移除</Button>
                      </Popconfirm>
                    ) : null
                  }
                ]}
              />
            )
          },
          ...(manager ? [{
            key: "invitations",
            label: "邀请",
            children: (
              <Space orientation="vertical" style={{ width: "100%" }} size="large">
                <Form form={inviteForm} layout="inline" onFinish={(values) => void run(
                  async () => { await apiPost(`/api/v1/tenants/${tenant.tenantId}/invitations`, values); inviteForm.resetFields(); },
                  "邀请已创建。邀请链接需由受邀者完成登录后接受。"
                )}>
                  <Form.Item name="email" rules={[{ required: true, type: "email", message: "请输入合法邮箱" }]}>
                    <Input placeholder="受邀邮箱" style={{ width: 240 }} />
                  </Form.Item>
                  <Form.Item name="role" initialValue="member">
                    <Select style={{ width: 120 }} options={[
                      { value: "member" }, { value: "admin", disabled: tenant.role !== "owner" }
                    ]} />
                  </Form.Item>
                  <Button type="primary" htmlType="submit">发送邀请</Button>
                </Form>
                <Table<InvitationRow>
                  rowKey="id" dataSource={invitations} size="small" pagination={false}
                  columns={[
                    { title: "邮箱", dataIndex: "email" },
                    { title: "角色", dataIndex: "role" },
                    {
                      title: "状态", dataIndex: "acceptedAt",
                      render: (_, row) => <Tag color={row.revokedAt ? "red" : row.acceptedAt ? "green" : "blue"}>
                        {row.revokedAt ? "已撤销" : row.acceptedAt ? "已接受" : "待接受"}
                      </Tag>
                    },
                    { title: "过期时间", dataIndex: "expiresAt", render: (value: string) => new Date(value).toLocaleString() },
                    {
                      title: "操作",
                      render: (_, row) => !row.revokedAt && !row.acceptedAt ? (
                        <Button size="small" onClick={() => void run(
                          () => apiPost(`/api/v1/tenants/${tenant.tenantId}/invitations/${row.id}/revoke`),
                          "邀请已撤销")}>撤销</Button>
                      ) : null
                    }
                  ]}
                />
              </Space>
            )
          }] : [])
        ]}
      />
    </Modal>
  );
}