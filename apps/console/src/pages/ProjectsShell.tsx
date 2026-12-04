import { useEffect, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { MobileMenuContext } from '../context/MobileMenu.js';
import { Sidebar } from '../components/Sidebar.js';
import { Topbar } from '../components/Topbar.js';
import { useTheme } from '../hooks/useTheme.js';
import type { VentureLoad } from './venture-data.js';
import { ProjectsAssistant } from './chat/ProjectsAssistant.js';
import '../styles/projects.css';

export type ProjectsTab = 'overview' | 'vision' | 'rocks' | 'todos' | 'issues' | 'scorecard' | 'meeting' | 'files' | 'data';

/**
 * Layout shared by the Projects pages: sidebar, topbar, a tab bar, and the assistant beside the page. The tabs that
 * belong to one business appear once a business is chosen; later steps add the scorecard and the rest beside them.
 */
export function ProjectsShell({ active, nodeId, children }: { active: ProjectsTab; nodeId?: string; children: ReactNode }) {
  const [theme, setTheme] = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    document.documentElement.dataset['mobileSidebar'] = mobileOpen ? 'open' : '';
  }, [mobileOpen]);

  return (
    <MobileMenuContext.Provider value={{ open: mobileOpen, setOpen: setMobileOpen }}>
      <div className="app-root">
        <Sidebar activeView="projects" theme={theme} onThemeChange={setTheme} />
        {mobileOpen && <div className="sidebar-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" />}
        <main className="main">
          <Topbar title="Projects" />
          <nav className="ven-tabs" aria-label="Projects sections">
            <Link to="/projects" className={`ven-tab${active === 'overview' ? ' is-active' : ''}`} aria-current={active === 'overview' ? 'page' : undefined}>
              Businesses
            </Link>
            <Link to="/projects/data" className={`ven-tab${active === 'data' ? ' is-active' : ''}`} aria-current={active === 'data' ? 'page' : undefined}>
              Data
            </Link>
            {nodeId && (
              <>
                <Link to="/projects/$nodeId/vision" params={{ nodeId }} className={`ven-tab${active === 'vision' ? ' is-active' : ''}`} aria-current={active === 'vision' ? 'page' : undefined}>
                  Vision
                </Link>
                <Link to="/projects/$nodeId/scorecard" params={{ nodeId }} className={`ven-tab${active === 'scorecard' ? ' is-active' : ''}`} aria-current={active === 'scorecard' ? 'page' : undefined}>
                  Scorecard
                </Link>
                <Link to="/projects/$nodeId/rocks" params={{ nodeId }} className={`ven-tab${active === 'rocks' ? ' is-active' : ''}`} aria-current={active === 'rocks' ? 'page' : undefined}>
                  Rocks
                </Link>
                <Link to="/projects/$nodeId/todos" params={{ nodeId }} className={`ven-tab${active === 'todos' ? ' is-active' : ''}`} aria-current={active === 'todos' ? 'page' : undefined}>
                  To-dos
                </Link>
                <Link to="/projects/$nodeId/issues" params={{ nodeId }} className={`ven-tab${active === 'issues' ? ' is-active' : ''}`} aria-current={active === 'issues' ? 'page' : undefined}>
                  Issues
                </Link>
                <Link to="/projects/$nodeId/meeting" params={{ nodeId }} className={`ven-tab${active === 'meeting' ? ' is-active' : ''}`} aria-current={active === 'meeting' ? 'page' : undefined}>
                  Meeting
                </Link>
                <Link to="/projects/$nodeId/files" params={{ nodeId }} className={`ven-tab${active === 'files' ? ' is-active' : ''}`} aria-current={active === 'files' ? 'page' : undefined}>
                  Files
                </Link>
              </>
            )}
          </nav>
          <div className="ven-scroll">
            <div className="ven-body">
              <ProjectsAssistant nodeId={nodeId}>{version => <div key={version}>{children}</div>}</ProjectsAssistant>
            </div>
          </div>
        </main>
      </div>
    </MobileMenuContext.Provider>
  );
}

/** Shown when the server answers 401 or 403, or fails. Never renders partial data. */
export function ProjectsGate({ load }: { load: VentureLoad<unknown> | null }) {
  if (!load) return <p className="dash-card-quiet" role="status">Loading…</p>;
  if (load.state === 'locked') {
    return (
      <div className="dash-card" role="alert">
        <h3 className="dash-card-title">Locked</h3>
        <p className="dash-card-quiet">Projects are private to the owner. Sign in as the owner to see them.</p>
      </div>
    );
  }
  if (load.state === 'error') {
    return <div className="dash-card" role="alert"><p className="dash-card-quiet">{load.message}</p></div>;
  }
  return null;
}
