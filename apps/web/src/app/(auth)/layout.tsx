import type { ReactNode } from 'react';
import { BrandMark } from '@/components/ui/Brand';
import { APP_NAME } from '@/components/ui/Page';
import { SignedInRedirect } from './SignedInRedirect';
import styles from './auth.module.css';

/**
 * Frame for the sign-in and registration screens. On a wide screen the left half is the night
 * panel with what the product is and one object from it, a rent receipt; the right half is the
 * form. On a phone the panel folds to a short band above the form, readable at 360px.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className={styles.page}>
      <aside className={`${styles.showcase} on-dark`}>
        <p className={styles.brand}>
          <BrandMark />
          <span>{APP_NAME}</span>
        </p>
        <div className={styles.pitch}>
          <p className={styles.headline}>Rent, leases and maintenance, kept in one book</p>
          <p className={styles.subhead}>Owners, managers, tenants and vendors each sign in to their own part of it.</p>
        </div>
        <ReceiptPreview />
      </aside>
      <div className={styles.formSide}>
        <main className={styles.main}>
          <SignedInRedirect />
          {children}
        </main>
      </div>
    </div>
  );
}

/**
 * A rent receipt as the product issues it, drawn in code with sample figures. It is an
 * illustration, so it is hidden from assistive technology.
 */
function ReceiptPreview() {
  return (
    <div className={styles.object} aria-hidden="true">
      <div className={styles.slipBehind} />
      <div className={styles.slip}>
        <div className={styles.slipHead}>
          <span className={styles.slipTitle}>Rent receipt</span>
          <span className={styles.slipRef}>RCT-2026-000061</span>
        </div>
        <p className={styles.slipAmount}>₹50,000.00</p>
        <p className={styles.slipNote}>Rent for December 2026</p>
        <div className={styles.tear} />
        <dl className={styles.slipFacts}>
          <div>
            <dt>Received from</dt>
            <dd>Kavya Menon</dd>
          </div>
          <div>
            <dt>For</dt>
            <dd>Lakeview Residency / A-302</dd>
          </div>
          <div>
            <dt>Paid by</dt>
            <dd>UPI</dd>
          </div>
          <div>
            <dt>Invoice</dt>
            <dd>INV-2026-000006</dd>
          </div>
        </dl>
        <div className={styles.stamp}>
          <span>Received</span>
          <span>5 Dec 2026</span>
        </div>
      </div>
    </div>
  );
}
