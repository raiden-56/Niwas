'use client';

import type { OrganizationType, OtpChallenge, Session } from '@pm/types';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { getRegistrationHandoff, setRegistrationHandoff, useAuth } from '@/lib/auth';
import { ORGANIZATION_TYPE_LABEL } from '@/lib/labels';
import { routes } from '@/lib/routes';
import { Button } from '@/components/ui/Button';
import { RadioGroupField, TextField } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import { Notice } from '@/components/ui/Status';
import styles from '../auth.module.css';

/**
 * Creates a new organization with the caller as its owner.
 * Arriving from sign-in with a code that was just checked skips straight to the details.
 */
export default function RegisterPage() {
  const { signIn } = useAuth();

  // A code verified on the sign-in screen for a number with no account. Held in memory only.
  const [handoff, setHandoff] = useState(getRegistrationHandoff);
  const [phone, setPhone] = useState(handoff?.phone ?? '');
  const [challenge, setChallenge] = useState<OtpChallenge | null>(null);
  const [otp, setOtp] = useState('');
  const [fullName, setFullName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [organizationType, setOrganizationType] = useState<OrganizationType | ''>('');
  const [alreadyRegistered, setAlreadyRegistered] = useState(false);
  const [codeLapsed, setCodeLapsed] = useState(false);

  // The hand-off is single use: once this screen has it, nothing else should.
  useEffect(() => {
    setRegistrationHandoff(null);
  }, []);

  const step: 'phone' | 'details' = handoff || challenge ? 'details' : 'phone';

  const phoneForm = useSubmit(async () => {
    const result = await api.post<OtpChallenge>('/auth/otp', { phone: phone.trim() });
    setChallenge(result);
    setOtp('');
    setCodeLapsed(false);
    setAlreadyRegistered(false);
  });

  const detailsForm = useSubmit(async () => {
    if (!organizationType) fail({ organization_type: 'Choose what describes you best.' });
    const challengeId = handoff?.challengeId ?? challenge?.challenge_id;
    const code = handoff?.otp ?? otp.trim();
    if (!challengeId) return;
    try {
      const session = await api.post<Session>('/auth/register', {
        challenge_id: challengeId,
        otp: code,
        full_name: fullName.trim(),
        organization_name: organizationName.trim(),
        organization_type: organizationType,
      });
      // SignedInRedirect (in the layout) takes over once the session is stored.
      signIn(session);
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === 'PHONE_ALREADY_REGISTERED') {
          setAlreadyRegistered(true);
          return;
        }
        if (error.code === 'OTP_INVALID') {
          if (handoff) {
            // The code from the sign-in screen can no longer be used: ask for a fresh one.
            setHandoff(null);
            setChallenge(null);
            setCodeLapsed(true);
            return;
          }
          fail({ otp: error.detail }, 'Check the code and try again.');
        }
      }
      throw error;
    }
  });

  function startOver() {
    setHandoff(null);
    setChallenge(null);
    setOtp('');
    setAlreadyRegistered(false);
  }

  return (
    <>
      <title>Create an organization</title>
      <section className="stack-4" aria-labelledby="register-heading">
        <div>
          <h1 id="register-heading" className={styles.heading}>
            Create an organization
          </h1>
          <p className={styles.lede}>For owners and property management firms. You become the owner of the new organization and can invite managers afterwards.</p>
        </div>

        {step === 'phone' ? (
          <Form form={phoneForm}>
            {codeLapsed ? (
              <Notice tone="warn" role="alert">
                That code can no longer be used. Send a new one to continue.
              </Notice>
            ) : null}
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
              hint="Ten digits, or with the country code. You will sign in with this number."
            />
            <FormActions>
              <SubmitButton block busyLabel="Sending code…">
                Send code
              </SubmitButton>
            </FormActions>
          </Form>
        ) : (
          <Form form={detailsForm}>
            <p className={styles.lede}>
              Registering <span className="num">{phone.trim()}</span>.
            </p>
            {handoff ? null : (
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
                  challenge?.dev_otp ? (
                    <span className={styles.dev}>
                      Development code: <span className={styles.devCode}>{challenge.dev_otp}</span>
                    </span>
                  ) : (
                    'Sent to your mobile number.'
                  )
                }
              />
            )}
            <TextField label="Your full name" name="full_name" autoComplete="name" value={fullName} onChange={setFullName} required maxLength={120} autoFocus={Boolean(handoff)} />
            <TextField
              label="Organization name"
              name="organization_name"
              autoComplete="organization"
              value={organizationName}
              onChange={setOrganizationName}
              required
              maxLength={160}
              hint="Shown on invoices and receipts. For an individual owner this can be your own name."
            />
            <RadioGroupField
              legend="What describes you best?"
              name="organization_type"
              value={organizationType}
              onChange={setOrganizationType}
              options={[
                { value: 'INDIVIDUAL_OWNER', label: ORGANIZATION_TYPE_LABEL.INDIVIDUAL_OWNER, description: 'You own the properties you will manage here.' },
                { value: 'MANAGEMENT_FIRM', label: ORGANIZATION_TYPE_LABEL.MANAGEMENT_FIRM, description: 'You manage properties on behalf of their owners.' },
              ]}
            />
            {alreadyRegistered ? (
              <Notice tone="warn" role="alert" title="This number already has an account">
                <p>
                  <Link href={routes.login}>Sign in</Link> with it instead, or use a different number.
                </p>
              </Notice>
            ) : null}
            <FormActions>
              <SubmitButton block busyLabel="Creating…">
                Create organization
              </SubmitButton>
              <Button variant="quiet" onClick={startOver}>
                Use a different number
              </Button>
            </FormActions>
          </Form>
        )}

        <p className={styles.alt}>
          Already have an account? <Link href={routes.login}>Sign in</Link>.
        </p>
      </section>
    </>
  );
}
