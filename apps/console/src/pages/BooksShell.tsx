import { useEffect, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { MobileMenuContext } from '../context/MobileMenu.js';
import { Sidebar } from '../components/Sidebar.js';
import { Topbar } from '../components/Topbar.js';
import { useTheme } from '../hooks/useTheme.js';

const TABS = [
  { to: '/books', label: 'Review' },
  { to: '/books/expenses', label: 'Expense reports' },
] as const;

/** Layout shared by the Company Books pages: sidebar, topbar and a tab bar. */
export function BooksShell({ active, children }: { active: (typeof TABS)[number]['to']; children: ReactNode }) {
  const [theme, setTheme] = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    document.documentElement.dataset['mobileSidebar'] = mobileOpen ? 'open' : '';
  }, [mobileOpen]);

  return (
    <MobileMenuContext.Provider value={{ open: mobileOpen, setOpen: setMobileOpen }}>
      <div className="app-root">
        <Sidebar activeView="books" theme={theme} onThemeChange={setTheme} />
        {mobileOpen && <div className="sidebar-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" />}
        <main className="main">
          <Topbar title="Books" />
          <nav className="bud-tabs" aria-label="Company Books sections">
            {TABS.map(t => (
              <Link key={t.to} to={t.to} className={`bud-tab${active === t.to ? ' is-active' : ''}`}
                aria-current={active === t.to ? 'page' : undefined}>
                {t.label}
              </Link>
            ))}
          </nav>
          {children}
        </main>
      </div>
    </MobileMenuContext.Provider>
  );
}
