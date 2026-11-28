'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, type FormEvent, useEffect, useState } from 'react';
import { Header } from '@/components/Header';
import { ApiError } from '@/lib/api/client';
import { useAuth } from '@/lib/firebase/auth_context';
import { safeRedirectPath } from '@/lib/nav/safe_redirect';
import { Button, Card, Input } from '@/lib/ui';

function friendlyError(err: unknown): string {
  // From Circls' own login codes (Indian numbers). Their messages are written
  // for customers; the generic ones (a malformed number, the per-IP limiter,
  // a server error) are not.
  if (err instanceof ApiError) {
    if (err.status !== undefined && err.status >= 500) return 'Something went wrong. Please try again.';
    if (err.status === 429 && err.code === 'bad_request') return 'Too many attempts. Please wait a bit and try again.';
    if (err.code === 'bad_request') return 'That phone number looks invalid. Use the full number with country code.';
    return err.message;
  }
  const code = (err as { code?: string })?.code ?? '';
  if (code.includes('invalid-phone-number')) return 'That phone number looks invalid. Use the full number with country code.';
  if (code.includes('invalid-verification-code')) return 'That code is incorrect. Please try again.';
  if (code.includes('code-expired')) return 'That code expired. Request a new one.';
  if (code.includes('too-many-requests')) return 'Too many attempts. Please wait a bit and try again.';
  if (code.includes('captcha')) return 'Verification check failed. Please reload and try again.';
  if (err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

/** Seconds the Resend button stays disabled after a code goes out. */
const RESEND_COOLDOWN_S = 30;
/** Resends allowed per number before we send the user back to the phone step. */
const MAX_RESENDS = 3;

/**
 * Best-effort E.164 normaliser: defaults to India (+91) when no + prefix.
 * Keeps only the digits either way, so "+1 (555) 555-0102" is as good as
 * "+15555550102".
 */
function toE164(raw: string): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  return trimmed.startsWith('+') ? `+${digits}` : `+91${digits}`;
}

function LoginInner() {
  const { startPhoneSignIn, confirmOtp } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  // Only a path on this site is ever followed after sign-in — never an
  // off-site or javascript: URL smuggled into the link.
  const redirect = safeRedirectPath(params.get('redirect'));

  const [step, setStep] = useState<'phone' | 'otp'>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Resend gating: a countdown so the button can't be hammered, and a cap so a
  // number that never receives an SMS goes back to the phone step instead of
  // burning attempts against Firebase's own throttle.
  const [cooldown, setCooldown] = useState(0);
  const [resendsLeft, setResendsLeft] = useState(MAX_RESENDS);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function handleSendCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await startPhoneSignIn(toE164(phone));
      setStep('otp');
      setCooldown(RESEND_COOLDOWN_S);
      setResendsLeft(MAX_RESENDS);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleResend() {
    if (busy || cooldown > 0 || resendsLeft <= 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await startPhoneSignIn(toE164(phone));
      setCode('');
      setResendsLeft((n) => n - 1);
      setCooldown(RESEND_COOLDOWN_S);
      setNotice('New code sent.');
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function backToPhone() {
    setStep('phone');
    setCode('');
    setError(null);
    setNotice(null);
    setCooldown(0);
    setResendsLeft(MAX_RESENDS);
  }

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await confirmOtp(code);
      router.replace(redirect);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen">
      <Header />
      <main className="mx-auto flex max-w-sm flex-col justify-center gap-6 px-4 py-12">
        <h1 className="mb-4 text-center font-display text-3xl font-extrabold text-ink">Welcome back</h1>
        <Card title="Sign in" subtitle="We'll text you a one-time code.">
          {step === 'phone' ? (
            <form onSubmit={handleSendCode} className="flex flex-col gap-4">
              <Input
                label="Phone number"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="+91 98765 43210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
                hint="Include your country code, e.g. +91 for India."
              />
              <Button type="submit" loading={busy} disabled={!phone.trim()}>
                Send code
              </Button>
            </form>
          ) : (
            <form onSubmit={handleVerify} className="flex flex-col gap-4">
              <Input
                label="Verification code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
                hint={`Sent to ${toE164(phone)}`}
              />
              <Button type="submit" loading={busy} disabled={!code.trim()}>
                Verify
              </Button>
              {resendsLeft > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy || cooldown > 0}
                  onClick={() => void handleResend()}
                >
                  {cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code'}
                </Button>
              ) : (
                <p className="text-center text-sm text-text-secondary">
                  Still no code? Check the number and try again.
                </p>
              )}
              <Button type="button" variant="ghost" size="sm" onClick={backToPhone}>
                Use a different number
              </Button>
            </form>
          )}
          {notice && !error && <p className="mt-3 text-sm font-semibold text-ink">{notice}</p>}
          {error && <p className="mt-3 text-sm font-semibold text-petal-red">{error}</p>}
        </Card>
      </main>
    </div>
  );
}

export default function LoginPage() {
  // useSearchParams requires a Suspense boundary in the app router.
  return (
    <Suspense fallback={null}>
      <LoginInner />
    </Suspense>
  );
}
