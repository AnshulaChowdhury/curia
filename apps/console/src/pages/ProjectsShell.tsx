import { useEffect, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { MobileMenuContext } from '../context/MobileMenu.js';
import { Sidebar } from '../components/Sidebar.js';
import { Topbar } from '../components/Topbar.js';
import { useTheme } from '../hooks/useTheme.js';
import { PERSONAL_TABS, ventureClient, type NodeKind, type VentureLoad } from './venture-data.js';
import { ProjectsAssistant } from './chat/ProjectsAssistant.js';
import '../styles/projects.css';

export type ProjectsTab = 'overview' | 'vision' | 'proforma' | 'rocks' | 'todos' | 'issues' | 'scorecard' | 'meeting' | 'files' | 'data';

type NodeTab = Exclude<ProjectsTab, 'overview' | 'data'>;
const NODE_TABS: Array<{ tab: NodeTab; label: string; to: `/projects/$nodeId/${NodeTab}` }> = [
  { tab: 'vision', label: 'Vision', to: '/projects/$nodeId/vision' },
  { tab: 'proforma', label: 'Pro forma', to: '/projects/$nodeId/proforma' },
  { tab: 'scorecard', label: 'Scorecard', to: '/projects/$nodeId/scorecard' },
  { tab: 'rocks', label: 'Rocks', to: '/projects/$nodeId/rocks' },
  { tab: 'todos', label: 'To-dos', to: '/projects/$nodeId/todos' },
  { tab: 'issues', label: 'Issues', to: '/projects/$nodeId/issues' },
  { tab: 'meeting', label: 'Meeting', to: '/projects/$nodeId/meeting' },
  { tab: 'files', label: 'Files', to: '/projects/$nodeId/files' },
];
const keptByPersonal = (tab: ProjectsTab): boolean => (PERSONAL_TABS as readonly string[]).includes(tab);

/**
 * The project that is open: its kind, so a personal project shows only its own tabs, and its name, for the assistant.
 * Null until read, or if it cannot be.
 */
function useOpenNode(nodeId: string | undefined, client: Pick<typeof ventureClient, 'loadNodes'>): { kind: NodeKind; name: string } | null {
  const [node, setNode] = useState<{ kind: NodeKind; name: string } | null>(null);
  useEffect(() => {
    if (!nodeId) { setNode(null); return; }
    let live = true;
    void client.loadNodes().then(load => {
      const found = load.state === 'ok' ? load.data.find(n => n.id === nodeId) : undefined;
      if (live) setNode(found ? { kind: found.kind, name: found.name } : null);
    });
    return () => { live = false; };
  }, [nodeId, client]);
  return node;
}

/**
 * Layout shared by the Projects pages: sidebar, topbar, a tab bar, and the assistant beside the page. The tabs that
 * belong to one business appear once a business is chosen; later steps add the scorecard and the rest beside them.
 */
export function ProjectsShell({ active, nodeId, children, client = ventureClient }: {
  active: ProjectsTab; nodeId?: string; children: ReactNode; client?: Pick<typeof ventureClient, 'loadNodes'>;
}) {
  const [theme, setTheme] = useTheme();
  const node = useOpenNode(nodeId, client);
  const personal = node?.kind === 'personal';
  const tabs = NODE_TABS.filter(t => !personal || keptByPersonal(t.tab));
  // A personal project keeps a scorecard, issues, to-dos and files (ADR-098); any other tab of it says so rather than show nothing.
  const outside = personal && nodeId !== undefined && active !== 'overview' && active !== 'data' && !keptByPersonal(active);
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
            {nodeId && tabs.map(t => (
              <Link key={t.tab} to={t.to} params={{ nodeId }} className={`ven-tab${active === t.tab ? ' is-active' : ''}`} aria-current={active === t.tab ? 'page' : undefined}>
                {t.label}
              </Link>
            ))}
          </nav>
          <div className="ven-scroll">
            <div className="ven-body">
              <ProjectsAssistant nodeId={nodeId} name={node?.name ?? null}>
                {version => (outside
                  ? (
                    <div className="dash-card" role="status">
                      <h2 className="dash-card-title">Not part of a personal project</h2>
                      <p className="dash-card-quiet">A personal project keeps a scorecard, issues, to-dos and files. Change it to a business on the Businesses tab to plan a vision, a pro forma, rocks and meetings.</p>
                    </div>
                  )
                  : <div key={version}>{children}</div>)}
              </ProjectsAssistant>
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
