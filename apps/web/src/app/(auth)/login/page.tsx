'use client';

import type { DemoAccount, OtpChallenge, Session } from '@pm/types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { setRegistrationHandoff, useAuth } from '@/lib/auth';
import { DEMO } from '@/lib/demo';
import { ROLE_LABEL, label } from '@/lib/labels';
import { routes } from '@/lib/routes';
import { Button } from '@/components/ui/Button';
import { RadioGroupField, TextField } from '@/components/ui/Field';
import { Form, FormActions, FormMessage, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import { Notice } from '@/components/ui/Status';
import styles from '../auth.module.css';

type Step = 'phone' | 'code' | 'organization';

interface OrganizationChoice {
  id: string;
  name: string;
  role: string;
}

export default function LoginPage() {
  const { signIn } = useAuth();
  const router = useRouter();

  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<OtpChallenge | null>(null);
  const [otp, setOtp] = useState('');
  const [choices, setChoices] = useState<OrganizationChoice[]>([]);
  const [organizationId, setOrganizationId] = useState('');
  const [noAccount, setNoAccount] = useState(false);
  const [resent, setResent] = useState(false);
  const phoneFieldRef = useRef<HTMLDivElement>(null);

  const requestCode = async () => {
    const result = await api.post<OtpChallenge>('/auth/otp', { phone: phone.trim() });
    setChallenge(result);
    setOtp('');
    setNoAccount(false);
    setStep('code');
  };

  /** The read-only demo has nothing to verify, so a sample account opens with one click. */
  const enterDemo = async (account: DemoAccount) => {
    try {
      const sent = await api.post<OtpChallenge>('/auth/otp', { phone: account.phone });
      signIn(await api.post<Session>('/auth/login', { challenge_id: sent.challenge_id, otp: sent.dev_otp ?? '' }));
    } catch {
      // Fall back to the ordinary steps, where any problem is explained on the form.
      setPhone(account.phone);
    }
  };

  const login = async (organization?: string) => {
    if (!challenge) return;
    try {
      const session = await api.post<Session>('/auth/login', {
        challenge_id: challenge.challenge_id,
        otp: otp.trim(),
        ...(organization ? { organization_id: organization } : {}),
      });
      // SignedInRedirect (in the layout) takes over once the session is stored.
      signIn(session);
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === 'ORGANIZATION_REQUIRED') {
          // The API lists the memberships as errors[]: field = organization id, code = role, message = name.
          setChoices(error.fieldErrors.map((item) => ({ id: item.field, role: item.code, name: item.message })));
          setOrganizationId('');
          setStep('organization');
          return;
        }
        if (error.code === 'ACCOUNT_NOT_FOUND') {
          setNoAccount(true);
          return;
        }
        if (error.code === 'OTP_INVALID' && !organization) {
          fail({ otp: error.detail }, 'Check the code and try again.');
        }
      }
      throw error;
    }
  };

  const phoneForm = useSubmit(requestCode);
  const codeForm = useSubmit(() => login());
  const organizationForm = useSubmit(async () => {
    if (!organizationId) fail({ organization_id: 'Choose an organization.' });
    await login(organizationId);
  });
  const resendForm = useSubmit(async () => {
    await requestCode();
    setResent(true);
  });

  function goToRegister() {
    if (challenge) setRegistrationHandoff({ phone: phone.trim(), challengeId: challenge.challenge_id, otp: otp.trim() });
    router.push(routes.register);
  }

  function startOver() {
    setStep('phone');
    setChallenge(null);
    setOtp('');
    setNoAccount(false);
    setResent(false);
  }

  return (
    <>
      <title>Sign in</title>
      {step === 'phone' ? (
        <section className="stack-4" aria-labelledby="sign-in-heading">
          <div>
            <h1 id="sign-in-heading" className={styles.heading}>
              Sign in
            </h1>
            <p className={styles.lede}>Enter your mobile number and we will send you a one-time code.</p>
          </div>
          {DEMO ? (
            <Notice tone="info" title="This is a read-only demo">
              <p>Choose a demo account below to look around. The data is made up, and nothing you change is saved.</p>
            </Notice>
          ) : null}
          <Form form={phoneForm}>
            <div ref={phoneFieldRef}>
              <TextField
                label="Mobile number"
                name="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={phone}
                onChange={setPhone}
                required
                maxLength={20}
                hint="Ten digits, or with the country code."
              />
            </div>
            <FormActions>
              <SubmitButton block busyLabel="Sending code…">
                Send code
              </SubmitButton>
            </FormActions>
          </Form>
          <p className={styles.alt}>
            New here and want to manage your own properties? <Link href={routes.register}>Create an organization</Link>.
          </p>
          <DemoAccounts
            onPick={(account) => {
              if (DEMO) {
                void enterDemo(account);
                return;
              }
              setPhone(account.phone);
              phoneFieldRef.current?.querySelector('input')?.focus();
            }}
          />
        </section>
      ) : null}

      {step === 'code' && challenge ? (
        <section className="stack-4" aria-labelledby="code-heading">
          <div>
            <h1 id="code-heading" className={styles.heading}>
              Enter the code
            </h1>
            <p className={styles.lede}>
              We sent a one-time code to <span className="num">{phone.trim()}</span>. It expires in {Math.max(1, Math.round(challenge.expires_in / 60))} minutes.
            </p>
          </div>
          <Form form={codeForm}>
            <TextField
              label="One-time code"
              name="otp"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={otp}
              onChange={setOtp}
              required
              autoFocus
              maxLength={8}
              pattern="[0-9]{4,8}"
              hint={
                challenge.dev_otp ? (
                  <span className={styles.dev}>
                    {DEMO ? 'Demo code:' : 'Development code:'} <span className={styles.devCode}>{challenge.dev_otp}</span>
                  </span>
                ) : undefined
              }
            />
            {noAccount ? (
              <Notice tone="warn" role="alert" title="No account uses this phone number yet">
                <p>If you were invited as a tenant, vendor or manager, check that this is the number you were invited with.</p>
                <p>To manage your own properties, create an organization with this number.</p>
                <p>
                  <Button onClick={goToRegister}>Create an organization</Button>
                </p>
              </Notice>
            ) : null}
            <FormActions>
              <SubmitButton block busyLabel="Signing in…">
                Sign in
              </SubmitButton>
            </FormActions>
          </Form>
          <Form form={resendForm}>
            <div className="cluster">
              <SubmitButton variant="quiet" busyLabel="Sending…">
                Send a new code
              </SubmitButton>
              <Button variant="quiet" onClick={startOver}>
                Use a different number
              </Button>
            </div>
            <div role="status">{resent && !resendForm.error ? <p className="small muted">A new code has been sent.</p> : null}</div>
            <FormMessage />
          </Form>
        </section>
      ) : null}

      {step === 'organization' ? (
        <section className="stack-4" aria-labelledby="organization-heading">
          <div>
            <h1 id="organization-heading" className={styles.heading}>
              Choose an organization
            </h1>
            <p className={styles.lede}>Your number belongs to more than one organization. You can switch later from the menu at the top.</p>
          </div>
          <Form form={organizationForm}>
            <RadioGroupField
              legend="Sign in to"
              name="organization_id"
              value={organizationId}
              onChange={setOrganizationId}
              options={choices.map((choice) => ({ value: choice.id, label: choice.name, description: label(ROLE_LABEL, choice.role) }))}
            />
            <FormActions>
              <SubmitButton block busyLabel="Signing in…">
                Continue
              </SubmitButton>
              <Button variant="quiet" onClick={startOver}>
                Start again
              </Button>
            </FormActions>
          </Form>
        </section>
      ) : null}
    </>
  );
}

/**
 * The seeded demo sign-ins, offered only when the API exposes them (development builds).
 * In production the endpoint answers 404 and this renders nothing.
 */
function DemoAccounts({ onPick }: { onPick: (account: DemoAccount) => void }) {
  const [accounts, setAccounts] = useState<DemoAccount[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<DemoAccount[]>('/dev/demo-accounts', { signal: controller.signal })
      .then((data) => setAccounts(Array.isArray(data) ? data : []))
      .catch(() => setAccounts([]));
    return () => controller.abort();
  }, []);

  if (accounts.length === 0) return null;

  return (
    <section className={styles.demo} aria-labelledby="demo-heading">
      <h2 id="demo-heading" className={styles.demoTitle}>
        Demo accounts
      </h2>
      <p className={styles.demoHint}>{DEMO ? 'Choose one to look around as that person.' : 'Choose one to fill in its number, then send the code.'}</p>
      <ul className={styles.demoList}>
        {accounts.map((account) => (
          <li key={account.phone}>
            <button type="button" className={styles.demoButton} onClick={() => onPick(account)}>
              <span className={styles.demoLabel}>{account.label}</span>
              <span className={styles.demoPhone}>{account.phone}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
