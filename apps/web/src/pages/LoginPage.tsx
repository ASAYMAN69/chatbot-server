import { useState } from 'react';
import { Activity, AlertCircle, Eye, EyeOff, Loader2, Lock } from 'lucide-react';
import type { AdminUser } from '@chatbot/shared';
import { api, ApiError } from '../api/client';

interface LoginPageProps {
  onLogin: (admin: AdminUser) => void;
}

export function LoginPage({ onLogin }: LoginPageProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!username.trim() || !password) {
      setError('Enter both username and password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.login({ username: username.trim(), password });
      onLogin(res.admin);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="console-grid-bg flex min-h-screen items-center justify-center bg-zinc-950 p-4">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_50%_30%,rgba(24,24,27,0.15),rgba(9,9,11,0.92)_70%)]" />
      <div className="relative z-10 w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-800 bg-[#111114] shadow-lg">
            <Activity className="h-5 w-5 text-emerald-400" />
          </div>
          <h1 className="text-base font-semibold tracking-tight text-zinc-100">Gateway CRM</h1>
          <p className="mt-1 text-xs text-zinc-500">Sign in to the API gateway admin console</p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="console-panel rounded-xl p-6 shadow-2xl shadow-black/40"
        >
          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-4">
            <div>
              <label
                htmlFor="login-username"
                className="mb-1.5 block text-[11px] font-medium text-zinc-300"
              >
                Username
              </label>
              <input
                id="login-username"
                type="text"
                autoComplete="username"
                autoFocus
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 transition-colors focus:border-zinc-600 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="mb-1.5 block text-[11px] font-medium text-zinc-300"
              >
                Password
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full rounded-md border border-zinc-800 bg-zinc-950 py-2 pr-9 pl-3 text-xs text-zinc-100 placeholder-zinc-600 transition-colors focus:border-zinc-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 flex items-center px-2.5 text-zinc-500 transition-colors hover:text-zinc-200"
                >
                  {showPassword ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-md bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Signing in…
                </>
              ) : (
                'Sign in'
              )}
            </button>
          </div>

          <div className="mt-5 flex items-start gap-2 border-t border-zinc-800/80 pt-3.5 text-[11px] leading-relaxed text-zinc-500">
            <Lock className="mt-0.5 h-3 w-3 shrink-0 text-zinc-600" />
            <span>
              Admin credentials are managed via <code className="font-mono text-zinc-400">.env</code>{' '}
              on the gateway server. Sessions use HTTP-only cookies.
            </span>
          </div>
        </form>
      </div>
    </div>
  );
}
