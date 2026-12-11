import Link from "next/link";

export default async function LoginPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const message = error
    ? "登录未能完成，请稍后重试或联系管理员检查身份提供方配置。"
    : "使用组织配置的身份提供方安全登录。";

  return (
    <main>
      <h1>登录 MCP SaaS</h1>
      <p>{message}</p>
      <Link href="/api/auth/login">使用身份提供方登录</Link>
    </main>
  );
}
