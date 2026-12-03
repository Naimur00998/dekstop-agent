import { cookies } from "next/headers";
import { Console } from "@/components/Console";
import { LoginForm } from "@/components/LoginForm";
import { credentialsConfigured, verifySession } from "@/server/console/credentials";
import { SESSION_COOKIE } from "@/server/console/http";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const sp = await searchParams;
  if (!credentialsConfigured()) {
    return (
      <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 p-8">
        <h1 className="text-2xl font-semibold">DesktopAgent</h1>
        <p className="text-[var(--muted)]">
          No console login is configured on this PC yet. There is no default login. In the project folder, run exactly:
        </p>
        <pre className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm">node scripts/set-console-password.mjs</pre>
        <p className="text-sm text-[var(--muted)]">
          It asks for a password (12+ characters, hidden) and stores only a scrypt hash on this PC. Then reopen this window.
        </p>
      </main>
    );
  }
  const jar = await cookies();
  if (!verifySession(jar.get(SESSION_COOKIE)?.value)) return <LoginForm />;
  return <Console initialView={sp.view === "log" ? "log" : undefined} />;
}
