import React, { useEffect, useState } from 'react';
import { Clock, ExternalLink, Inbox, LogOut, Send, ShieldCheck } from 'lucide-react';
import type { AuthStateSnapshot } from '../../lib/auth';
import { DASHBOARD_URL } from '../../lib/config';
import { bgClient } from '../../lib/runtime-client';
import { ActivityTab } from './components/ActivityTab';
import { RequestFilesTab } from './components/RequestFilesTab';
import { SendFilesTab } from './components/SendFilesTab';

type PopupTab = 'send' | 'request' | 'activity';

export const App: React.FC = () => {
  const [auth, setAuth] = useState<AuthStateSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [tab, setTab] = useState<PopupTab>('send');

  useEffect(() => {
    let active = true;
    bgClient
      .getAuthState()
      .then((state) => {
        if (active) {
          setAuth(state);
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setAuth({ authenticated: false, user: null });
          setLoading(false);
        }
      });

    const listener = (msg: unknown) => {
      const evt = msg as { type?: string; state?: AuthStateSnapshot } | undefined;
      if (evt?.type === 'AUTH_STATE_CHANGED' && evt.state && active) {
        setAuth(evt.state);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      active = false;
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, []);

  const handleLogin = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      const state = await bgClient.login();
      setAuth(state);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSigningIn(false);
    }
  };

  const handleLogout = async () => {
    await bgClient.logout().catch(() => undefined);
    setAuth({ authenticated: false, user: null });
  };

  const handleAuthRequired = () => {
    setAuth({ authenticated: false, user: null });
  };

  return (
    <div className="flex min-h-[480px] flex-col bg-[#F6F4F0] text-[#141413]">
      {/* Header */}
      <header className="flex items-center justify-between border-b border-[#E5E2DC] bg-white px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#E6511A] text-[12px] font-extrabold tracking-tight text-white shadow-xs"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            3F
          </span>
          <div>
            <h1
              className="text-[14px] font-bold leading-tight text-[#141413]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              3F Secure Share
            </h1>
            <p className="text-[10px] text-[#525866]">
              {auth?.authenticated && auth.user ? auth.user.email : 'Zero-Knowledge Encrypted Transfer'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <a
            href={DASHBOARD_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="Open share.3fconstruction.net"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#525866] hover:bg-[#F6F4F0] hover:text-[#141413]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          {auth?.authenticated && (
            <button
              type="button"
              onClick={handleLogout}
              title="Sign out"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#525866] hover:bg-red-50 hover:text-red-600 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 p-3.5">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-[12px] text-[#525866]">
            Checking 3F session…
          </div>
        ) : !auth?.authenticated ? (
          <div className="mt-4 rounded-xl border border-[#E5E2DC] bg-white p-5 text-center shadow-xs">
            <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#FFF3EE] text-[#E6511A]">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <h2
              className="mb-1.5 text-[15px] font-bold text-[#141413]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Sign in with 3F Google SSO
            </h2>
            <p className="mb-4 text-[12px] text-[#525866]">
              Encrypt and send files up to 1 GB or generate one-time upload links for subcontractors
              and clients.
            </p>
            {authError && (
              <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-left text-[12px] text-red-700">
                {authError}
              </div>
            )}
            <button
              type="button"
              onClick={handleLogin}
              disabled={signingIn}
              className="w-full rounded-lg bg-[#E6511A] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#C84312] disabled:opacity-60 cursor-pointer"
            >
              {signingIn ? 'Signing in…' : 'Sign in with 3F Google SSO'}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Navigation Tabs */}
            <nav className="grid grid-cols-3 gap-1 rounded-xl border border-[#E5E2DC] bg-white p-1">
              {(
                [
                  { id: 'send', label: 'Send Files', icon: Send },
                  { id: 'request', label: 'Request File', icon: Inbox },
                  { id: 'activity', label: 'Activity', icon: Clock },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12px] font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#E6511A] text-white shadow-xs'
                        : 'text-[#525866] hover:bg-[#F6F4F0] hover:text-[#141413]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </nav>

            {tab === 'send' && <SendFilesTab onAuthRequired={handleAuthRequired} />}
            {tab === 'request' && <RequestFilesTab onAuthRequired={handleAuthRequired} />}
            {tab === 'activity' && <ActivityTab onAuthRequired={handleAuthRequired} />}
          </div>
        )}
      </main>
    </div>
  );
};
