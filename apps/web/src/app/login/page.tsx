import { LoginView } from "@/components/layout/login-view";
import { AppProviders } from "@/components/layout/app-providers";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return <AppProviders><LoginView error={Boolean(error)} /></AppProviders>;
}
