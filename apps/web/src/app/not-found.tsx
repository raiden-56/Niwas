import Link from 'next/link';
import { APP_NAME } from '@/components/ui/Page';
import styles from './standalone.module.css';

export default function NotFound() {
  return (
    <main className={styles.page}>
      <title>{`Page not found · ${APP_NAME}`}</title>
      <div className={styles.box}>
        <h1>Page not found</h1>
        <p className={styles.text}>There is nothing at this address. It may have been mistyped, or the record may no longer exist.</p>
        <p>
          <Link href="/">Go to your home page</Link>
        </p>
      </div>
    </main>
  );
}
