"use client";

import { useHydrated } from "@/components/ui/use-hydrated";
import { ConsentChecks, type ConsentState } from "@/components/features/ConsentChecks";
import { redeemFriendCode } from "@/lib/actions/friend-invites";
import { registerWithToken } from "@/lib/actions/invite-tokens";
import { LEGAL_VERSION } from "@/lib/constants/legal";
import { authClient } from "@/lib/auth-client";
import { callAction } from "@/lib/utils/stale-bundle";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

export function SignupForm() {
  // Invite links (/signup?token=...) still go through registerWithToken so the
  // token's use is counted; everyone else signs up directly.
  const searchParams = useSearchParams();
  const inviteToken = searchParams.get("token")?.trim() ?? "";
  // A friend's share link (/welcome?ref=...): the new account sends them a friend request.
  const friendCode = searchParams.get("ref")?.trim() ?? "";
  const hydrated = useHydrated();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState<ConsentState>({ terms: false, healthData: false });

  // Sent with the new account and stored with it (src/lib/auth.ts), never in a
  // request of its own after sign-in, which could fail unseen.
  const consentRecord = { version: LEGAL_VERSION, ...consent };

  // After sign-in. A failure only means starting without the friend.
  async function connectInviter() {
    if (friendCode) await callAction(redeemFriendCode({ code: friendCode })).catch(() => {});
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !email.trim() || !password) return;
    if (!consent.terms || !consent.healthData) {
      setError("Please tick both boxes to create an account.");
      return;
    }

    setLoading(true);
    setError("");

    if (inviteToken) {
      const result = await callAction(registerWithToken(inviteToken, name, email, password, consentRecord));
      if (!result.success) {
        setError(result.error);
        setLoading(false);
        return;
      }
      const signInResult = await authClient.signIn.email({
        email: email.trim().toLowerCase(),
        password,
      });
      // Account was created; fall back to signing in manually.
      if (!signInResult.error) await connectInviter();
      window.location.href = signInResult.error ? "/login" : "/";
      return;
    }

    // Signs the new user in on success (better-auth autoSignIn). The client's
    // type doesn't know `consent`; the server reads it from the body.
    const body: Parameters<typeof authClient.signUp.email>[0] & { consent: typeof consentRecord } = {
      name: name.trim(),
      email: email.trim().toLowerCase(),
      password,
      consent: consentRecord,
    };
    const result = await authClient.signUp.email(body);

    if (result.error) {
      setError(
        result.error.status === 429
          ? "Too many attempts. Please try again later."
          : result.error.code === "USER_ALREADY_EXISTS"
            ? "An account with this email already exists."
            : (result.error.message ?? "Failed to create account. Please try again."),
      );
      setLoading(false);
      return;
    }

    await connectInviter();
    window.location.href = "/";
  }

  return (
    <form method="post" onSubmit={handleSubmit}>
      {/* Disabled until hydration: before it, a tap is a native POST that
          returns an empty form, and React resets what was typed. Browsers do
          not autofill a new account form on load, so nothing is lost. */}
      <fieldset disabled={!hydrated} className="min-w-0 space-y-4">
        <div className="space-y-2">
          <label htmlFor="name" className="text-sm font-medium">
            Name
          </label>
          <input
            id="name"
            type="text"
            autoComplete="name"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            className="w-full rounded-xl border border-border bg-muted px-4 py-3 text-base outline-none focus:ring-2 focus:ring-primary transition-shadow"
          />
        </div>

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
            value={email}
            onChange={(e) => setEmail(e.target.value)}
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
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 8 characters"
            className="w-full rounded-xl border border-border bg-muted px-4 py-3 text-base outline-none focus:ring-2 focus:ring-primary transition-shadow"
          />
        </div>

        <ConsentChecks value={consent} onChange={(v) => { setConsent(v); setError(""); }} />

        {friendCode && (
          <p className="text-sm text-muted-foreground">
            The person who invited you gets a friend request from you. They see your workouts only once they accept.
          </p>
        )}

        {error && (
          <p className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className={`mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-4 text-base font-semibold text-primary-foreground active:opacity-80 transition-opacity ${loading ? "opacity-50" : ""}`}
        >
          {loading ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              Creating account…
            </>
          ) : (
            "Create Account"
          )}
        </button>

        <p className="text-center text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link href="/login" className="text-primary font-medium">
            Sign in
          </Link>
        </p>
      </fieldset>
    </form>
  );
}
