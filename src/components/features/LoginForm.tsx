"use client";

import { useHydrated } from "@/components/ui/use-hydrated";
import { authClient } from "@/lib/auth-client";
import { signInRedirect } from "@/lib/utils/sign-in-redirect";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

function LoginFormContent() {
  const searchParams = useSearchParams();
  // Embedded on /welcome, which an invite link opens with ?token=...
  const inviteToken = searchParams.get("token")?.trim() ?? "";
  const hydrated = useHydrated();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // The fields are uncontrolled: text typed or autofilled before hydration
  // stays, as React does not own their value. Read them at submit.
  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    if (!email.trim() || !password) return;

    setLoading(true);
    setError("");

    const result = await authClient.signIn.email({
      email: email.trim().toLowerCase(),
      password,
    });

    if (result.error) {
      // A throttled attempt is not a wrong password. Reporting it as one sends
      // the user round the same failing loop — retyping a password that was
      // right all along, each retry extending the block — with nothing telling
      // them to simply wait.
      setError(
        result.error.status === 429
          ? "Too many attempts. Wait a minute, then try again."
          : "Invalid email or password.",
      );
      setLoading(false);
      return;
    }

    const target = signInRedirect(result.data, searchParams.get("from"));
    if (target) window.location.href = target;
  }

  return (
    <form method="post" onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2">
        <label htmlFor="email" className="text-sm font-medium">
          Email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          autoCapitalize="none"
          required
          name="email"
          placeholder="you@example.com"
          className="w-full rounded-xl border border-border bg-muted px-4 py-3 text-base outline-none focus:ring-2 focus:ring-primary transition-shadow"
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="password" className="text-sm font-medium">
          Password
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          name="password"
          placeholder="••••••••"
          className="w-full rounded-xl border border-border bg-muted px-4 py-3 text-base outline-none focus:ring-2 focus:ring-primary transition-shadow"
        />
      </div>

      {error && (
        <p className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      <button
        type="submit"
        // Before hydration a tap is a native POST that returns an empty form.
        disabled={!hydrated || loading}
        className={`mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-4 text-base font-semibold text-primary-foreground active:opacity-80 transition-opacity ${loading ? "opacity-50" : ""}`}
      >
        {loading ? (
          <>
            <Loader2 className="h-5 w-5 animate-spin" />
            Signing in…
          </>
        ) : (
          "Sign In"
        )}
      </button>

      <p className="text-center text-sm text-muted-foreground">
        New here?{" "}
        <Link
          href={inviteToken ? `/signup?token=${encodeURIComponent(inviteToken)}` : "/signup"}
          className="text-primary font-medium"
        >
          Create account
        </Link>
      </p>
    </form>
  );
}

export function LoginForm() {
  return (
    <Suspense>
      <LoginFormContent />
    </Suspense>
  );
}
