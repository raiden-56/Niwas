'use client';

import type { Role } from '@pm/types';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { errorMessage } from '@/lib/api';
import { currentTime } from '@/lib/clock';
import { DEMO } from '@/lib/demo';
import { rememberReturnPath, useAuth, useMe } from '@/lib/auth';
import { ROLE_LABEL, label } from '@/lib/labels';
import { usePopover } from '@/lib/popover';
import { isCurrentSection, navFor, type NavIcon, type NavItem } from '@/lib/roles';
import { currentAppPath, routes } from '@/lib/routes';
import { EmptyState } from '@/components/ui/States';
import { ButtonLink } from '@/components/ui/Button';
import { APP_NAME } from '@/components/ui/Page';
import { BrandMark, initials } from '@/components/ui/Brand';
import {
  BriefcaseBusiness,
  Building2,
  ChevronDown,
  ClipboardList,
  Coins,
  Ellipsis,
  FileText,
  HardHat,
  History,
  House,
  Landmark,
  LayoutDashboard,
  LogOut,
  ReceiptIndianRupee,
  ScrollText,
  Settings,
  Users,
  Wallet,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { NotificationBell, NotificationsProvider } from './Notifications';
import styles from './AppShell.module.css';

/** One line icon per destination: one set, one size, one stroke, the colour of its label. */
const ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  home: House,
  jobs: BriefcaseBusiness,
  properties: Building2,
  tenants: Users,
  leases: ScrollText,
  rent: ReceiptIndianRupee,
  payments: Wallet,
  maintenance: Wrench,
  vendors: HardHat,
  workOrders: ClipboardList,
  expenses: Coins,
  settlements: Landmark,
  settings: Settings,
  auditLog: History,
  quotations: FileText,
};

function NavGlyph({ name }: { name: NavIcon }) {
  const Icon = ICONS[name];
  return <Icon size={18} strokeWidth={1.5} aria-hidden="true" className={styles.navIcon} />;
}

/** Consecutive items that share a section become one group under one heading. */
function groupNav(nav: NavItem[]): { title: string | null; items: NavItem[] }[] {
  const groups: { title: string | null; items: NavItem[] }[] = [];
  for (const item of nav) {
    const title = item.section ?? null;
    const last = groups[groups.length - 1];
    if (last && last.title === title) last.items.push(item);
    else groups.push({ title, items: [item] });
  }
  return groups;
}

function today(): string {
  return new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(currentTime()));
}

/**
 * The signed-in frame: sidebar on wide screens, bottom navigation on phones, and a top bar with
 * notifications and the user menu. Nothing inside renders until the session has been restored;
 * a visitor without a session is sent to the sign-in page.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === 'anonymous') {
      rememberReturnPath(currentAppPath());
      router.replace(routes.login);
    }
  }, [status, router]);

  if (status !== 'authenticated' || !user) {
    return (
      <div className={styles.waiting} role="status">
        <p>{status === 'anonymous' ? 'Taking you to sign in…' : 'Opening your account…'}</p>
      </div>
    );
  }

  const nav = navFor(user.role);
  // Everything below is keyed by organization and role, so switching either starts each screen afresh.
  const scope = `${user.organization.id}:${user.role}`;

  return (
    <NotificationsProvider key={scope}>
      <div className={styles.shell}>
        <a href="#main" className={styles.skip}>
          Skip to content
        </a>

        <aside className={`${styles.sidebar} on-dark no-print`}>
          <div className={styles.brand}>
            <BrandMark />
            <div className={styles.brandText}>
              <p className={styles.brandOrg}>{user.organization.name}</p>
              <p className={styles.brandApp}>{APP_NAME}</p>
            </div>
          </div>
          <nav aria-label="Main" className={styles.nav}>
            {groupNav(nav).map((group, index) => (
              <div key={group.title ?? `group-${index}`} className={styles.navGroup}>
                {group.title ? <p className={styles.navHeading}>{group.title}</p> : null}
                <ul className={styles.navList}>
                  {group.items.map((item) => (
                    <li key={item.href}>
                      <SideLink item={item} pathname={pathname} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </aside>

        <div className={styles.column}>
          <header className={`${styles.topbar} no-print`}>
            <p className={styles.topbarOrg}>
              <BrandMark size={22} />
              <span>{user.organization.name}</span>
            </p>
            <p className={styles.topbarDate}>{today()}</p>
            {DEMO ? (
              <p className={styles.topbarDemo} title="Sample data. Nothing you change here is saved.">
                <span className={styles.topbarDemoWide}>Read-only demo</span>
                <span className={styles.topbarDemoNarrow}>Demo</span>
              </p>
            ) : null}
            <div className={styles.topbarTools}>
              <NotificationBell />
              <UserMenu />
            </div>
          </header>
          <main id="main" tabIndex={-1} className={styles.main} key={scope}>
            {children}
          </main>
        </div>

        <BottomNav nav={nav} pathname={pathname} />
      </div>
    </NotificationsProvider>
  );
}

function SideLink({ item, pathname }: { item: NavItem; pathname: string }) {
  const current = isCurrentSection(item.href, pathname);
  return (
    <Link href={item.href} className={current ? `${styles.navLink} ${styles.navCurrent}` : styles.navLink} aria-current={current ? 'page' : undefined}>
      <NavGlyph name={item.icon} />
      <span className={styles.navLabel}>{item.label}</span>
    </Link>
  );
}

function BottomNav({ nav, pathname }: { nav: NavItem[]; pathname: string }) {
  const primary = nav.filter((item) => item.primary);
  const rest = nav.filter((item) => !item.primary);
  const { open, toggle, close, triggerRef, panelRef } = usePopover<HTMLDivElement>();
  const restCurrent = rest.some((item) => isCurrentSection(item.href, pathname));

  // The panel sits before the tab bar in the page, so without this a keyboard would have to travel
  // back through every tab to reach it.
  useEffect(() => {
    if (open) panelRef.current?.querySelector('a')?.focus();
  }, [open, panelRef]);

  return (
    <nav className={`${styles.bottomNav} no-print`} aria-label="Main">
      {open ? (
        <div ref={panelRef} className={styles.morePanel} id="more-navigation">
          <ul className={styles.moreList}>
            {rest.map((item) => {
              const current = isCurrentSection(item.href, pathname);
              return (
                <li key={item.href}>
                  <Link href={item.href} className={current ? `${styles.moreLink} ${styles.navCurrent}` : styles.moreLink} aria-current={current ? 'page' : undefined} onClick={close}>
                    <NavGlyph name={item.icon} />
                    <span>{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <ul className={styles.bottomList}>
        {primary.map((item) => {
          const current = isCurrentSection(item.href, pathname);
          return (
            <li key={item.href}>
              <Link href={item.href} className={current ? `${styles.bottomLink} ${styles.bottomCurrent}` : styles.bottomLink} aria-current={current ? 'page' : undefined}>
                <NavGlyph name={item.icon} />
                <span>{item.label}</span>
              </Link>
            </li>
          );
        })}
        {rest.length > 0 ? (
          <li>
            <button
              ref={triggerRef}
              type="button"
              className={restCurrent || open ? `${styles.bottomLink} ${styles.bottomCurrent}` : styles.bottomLink}
              aria-expanded={open}
              aria-controls="more-navigation"
              onClick={toggle}
            >
              <Ellipsis size={18} strokeWidth={1.5} aria-hidden="true" className={styles.navIcon} />
              <span>More</span>
            </button>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}

function UserMenu() {
  const me = useMe();
  const { signOut, switchOrganization } = useAuth();
  const router = useRouter();
  const { open, toggle, close, triggerRef, panelRef } = usePopover();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const others = me.memberships.filter((membership) => membership.organization_id !== me.organization.id || membership.role !== me.role);

  async function onSwitch(organizationId: string) {
    setBusy(organizationId);
    setError(null);
    try {
      await switchOrganization(organizationId);
      close();
      router.replace(routes.home);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  async function onSignOut() {
    setBusy('sign-out');
    await signOut();
    router.replace(routes.login);
  }

  return (
    <div className={styles.userWrap}>
      <button ref={triggerRef} type="button" className={styles.userButton} aria-expanded={open} aria-haspopup="true" onClick={toggle}>
        <span className={styles.avatar} aria-hidden="true">
          {initials(me.full_name)}
        </span>
        <span className={styles.userText}>
          <span className={styles.userName}>{me.full_name}</span>
          <span className={styles.userRole}>{label(ROLE_LABEL, me.role)}</span>
        </span>
        <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" className={styles.caret} />
      </button>
      {open ? (
        <div ref={panelRef} className={styles.userPanel} role="region" aria-label="Your account">
          <dl className={styles.userFacts}>
            <div>
              <dt>Signed in as</dt>
              <dd>{me.full_name}</dd>
            </div>
            <div>
              <dt>Role</dt>
              <dd>{label(ROLE_LABEL, me.role)}</dd>
            </div>
            <div>
              <dt>Organization</dt>
              <dd>{me.organization.name}</dd>
            </div>
          </dl>

          {others.length > 0 ? (
            <div className={styles.userSection}>
              <p className={styles.userSectionTitle}>Switch organization</p>
              <ul className={styles.orgList}>
                {others.map((membership) => (
                  <li key={`${membership.organization_id}:${membership.role}`}>
                    <button type="button" className={styles.orgButton} disabled={busy !== null} onClick={() => void onSwitch(membership.organization_id)}>
                      <span className={styles.orgName}>{membership.organization_name}</span>
                      <span className={styles.orgRole}>{busy === membership.organization_id ? 'Switching…' : label(ROLE_LABEL, membership.role)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {error ? (
                <p className={styles.userError} role="alert">
                  {error}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className={styles.userSection}>
            <button type="button" className={styles.signOut} disabled={busy !== null} onClick={() => void onSignOut()}>
              <LogOut size={16} strokeWidth={1.5} aria-hidden="true" />
              {busy === 'sign-out' ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Wraps a screen that only some roles use. Other roles never see a link to it; if they arrive
 * anyway they get a plain explanation instead of a screen full of refusals from the API.
 */
export function RoleGate({ roles, children }: { roles: readonly Role[]; children: ReactNode }) {
  const me = useMe();
  if (!roles.includes(me.role)) {
    return (
      <EmptyState title="This screen is not part of your account" action={<ButtonLink href={routes.home}>Go to your home page</ButtonLink>}>
        <p>You are signed in as {label(ROLE_LABEL, me.role).toLowerCase()}. This screen is for another role.</p>
      </EmptyState>
    );
  }
  return <>{children}</>;
}
