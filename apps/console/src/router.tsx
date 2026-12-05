import { lazy, Suspense } from 'react';
import {
  createRouter,
  createRoute,
  createRootRoute,
  Outlet,
  redirect,
} from '@tanstack/react-router';
import LoginPage from './pages/LoginPage';
import { getSessionInfo } from './api';
import { clampWizardStep } from './pages/wizard-utils';
import { noteResolvedPath } from './pages/chat/ask-handoff';

// Route components are lazy-loaded so Vite produces separate chunks per route.
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const AutonomyPage = lazy(() =>
  import('./pages/SettingsPage').then(m => ({ default: m.AutonomyPage })),
);
const PersonalityPage = lazy(() => import('./pages/PersonalitySettingsPage'));
const GhostwritingPage = lazy(() => import('./pages/GhostwritingSettingsPage'));
const PosturePage = lazy(() => import('./pages/PostureSettingsPage'));
const MemoryPage = lazy(() => import('./pages/MemorySettingsPage'));
const HistoryPage = lazy(() => import('./pages/HistorySettingsPage'));
const SystemPage = lazy(() => import('./pages/SystemSettingsPage'));
const ToolsPage = lazy(() =>
  import('./pages/RegistrySettings').then(m => ({ default: m.ToolsPage })),
);
const AgentsPage = lazy(() =>
  import('./pages/RegistrySettings').then(m => ({ default: m.AgentsPage })),
);
const ConnectionsPage = lazy(() => import('./pages/ConnectionsPage'));
const ChannelsPage = lazy(() =>
  import('./pages/ChannelSettings').then(m => ({ default: m.ChannelsPage })),
);
const McpToolsPage = lazy(() => import('./pages/McpToolsPage'));
const WizardPage = lazy(() => import('./pages/WizardPage'));
const SecretCapturePage = lazy(() => import('./pages/SecretCapturePage'));
const ContactsPage = lazy(() => import('./pages/ContactsPage'));
const JobsPage = lazy(() => import('./pages/JobsPage'));
const BooksReviewPage = lazy(() => import('./pages/BooksReviewPage'));
const ExpenseReportsPage = lazy(() => import('./pages/ExpenseReportsPage'));
const BudgetOverviewPage = lazy(() => import('./pages/BudgetOverviewPage'));
const BudgetsPage = lazy(() => import('./pages/BudgetsPage'));
const BudgetRulesPage = lazy(() => import('./pages/BudgetRulesPage'));
const BudgetCategoriesPage = lazy(() => import('./pages/BudgetCategoriesPage'));
const BudgetCategorizePage = lazy(() => import('./pages/BudgetCategorizePage'));
const SheetPage = lazy(() => import('./pages/SheetPage'));
const BudgetConnectBankPage = lazy(() => import('./pages/BudgetConnectBankPage'));
const TasksPage = lazy(() => import('./pages/TasksPage'));
const ProjectsPage = lazy(() => import('./pages/ProjectsPage'));
const VisionPage = lazy(() => import('./pages/VisionPage'));
const RocksPage = lazy(() => import('./pages/RocksPage'));
const TodosPage = lazy(() => import('./pages/TodosPage'));
const IssuesPage = lazy(() => import('./pages/IssuesPage'));
const ProjectFilesPage = lazy(() => import('./pages/ProjectFilesPage'));
const ProFormaPage = lazy(() => import('./pages/ProFormaPage'));
const ScorecardPage = lazy(() => import('./pages/ScorecardPage'));
const MeetingPage = lazy(() => import('./pages/MeetingPage'));
const DataPage = lazy(() => import('./pages/DataPage'));
const KgPage = lazy(() => import('./pages/KgPage'));
const DocumentsPage = lazy(() => import('./pages/DocumentsPage'));
const ChatPage = lazy(() => import('./pages/ChatPage'));

const rootRoute = createRootRoute({
  component: () => (
    <Suspense fallback={null}>
      <Outlet />
    </Suspense>
  ),
});

// Layout route that guards all protected pages.
// Checks auth and first-run state in one shot to avoid a double-fetch.
const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'authed',
  beforeLoad: async ({ location }) => {
    const session = await getSessionInfo();
    if (!session.valid) throw redirect({ to: '/login' });
    // First-run redirect: push to /setup if not yet configured, unless already
    // heading there (avoids a redirect loop).
    if (!session.configured && location.pathname !== '/setup') {
      throw redirect({ to: '/setup', search: { step: 1 } });
    }
  },
});

const dashboardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/',
  component: DashboardPage,
});

const chatRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/chat',
  component: ChatPage,
});

// Setup wizard — full-screen, no sidebar/topbar.
const setupRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/setup',
  validateSearch: (search: Record<string, unknown>) => ({
    step: clampWizardStep(search['step']),
  }),
  component: WizardPage,
});

// Settings layout route — bare /settings redirects to the default section.
const settingsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/settings',
  beforeLoad: ({ location }) => {
    if (location.pathname === '/settings' || location.pathname === '/settings/') {
      throw redirect({ to: '/settings/personality' });
    }
  },
  component: () => (
    <Suspense fallback={null}>
      <Outlet />
    </Suspense>
  ),
});

const personalityRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/personality',
  component: PersonalityPage,
});

const ghostwritingRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/ghostwriting',
  component: GhostwritingPage,
});

// Preserve the pre-rename URL introduced earlier in this PR (#1376).
const assistantRedirect = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/assistant',
  beforeLoad: () => { throw redirect({ to: '/settings/personality' }); },
});

const postureRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/posture',
  component: PosturePage,
});

const autonomyRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/autonomy',
  component: AutonomyPage,
});

const historyRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/history',
  component: HistoryPage,
});

const memoryRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/memory',
  component: MemoryPage,
});

// System is a standalone top-level page (peer to Tools/Agents/Channels), no
// longer rendered inside the settings shell. Preserve old /settings/system
// bookmarks by redirecting to /system (#1765).
const systemRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/system',
  component: SystemPage,
});

const systemSettingsRedirect = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/system',
  beforeLoad: () => { throw redirect({ to: '/system' }); },
});

// Tools and Agents are standalone top-level pages (peer to Contacts/Tasks),
// no longer rendered inside the settings shell. Preserve old /settings/skills,
// /skills, and /settings/agents URLs by redirecting to the new paths.
const skillsSettingsRedirect = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/skills',
  beforeLoad: () => { throw redirect({ to: '/tools' }); },
});

const legacySkillsRedirect = createRoute({
  getParentRoute: () => authedRoute,
  path: '/skills',
  beforeLoad: () => { throw redirect({ to: '/tools' }); },
});

const agentsSettingsRedirect = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/agents',
  beforeLoad: () => { throw redirect({ to: '/agents' }); },
});

// Legacy stub — Workspace was removed in #1376; send bookmarks to the new default.
const workspaceRedirect = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/workspace',
  beforeLoad: () => { throw redirect({ to: '/settings/personality' }); },
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
});

// Public secret-capture form (#971). Child of rootRoute — NOT authedRoute — so it renders
// without a session: the single-use token in the path is the only credential.
const secretCaptureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/secret-capture/$token',
  component: SecretCapturePage,
});

const contactsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/contacts',
  component: ContactsPage,
});

const jobsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/jobs',
  component: JobsPage,
});

const booksRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/books',
  component: BooksReviewPage,
});

const booksExpensesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/books/expenses',
  component: ExpenseReportsPage,
});

const projectsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects',
  component: ProjectsPage,
});

const projectsVisionRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects/$nodeId/vision',
  component: VisionPage,
});

const projectsRocksRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects/$nodeId/rocks',
  component: RocksPage,
});

const projectsTodosRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects/$nodeId/todos',
  component: TodosPage,
});

const projectsIssuesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects/$nodeId/issues',
  component: IssuesPage,
});

const projectsFilesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects/$nodeId/files',
  component: ProjectFilesPage,
});

const projectsProFormaRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects/$nodeId/proforma',
  component: ProFormaPage,
});

const projectsScorecardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects/$nodeId/scorecard',
  component: ScorecardPage,
});

const projectsDataRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects/data',
  component: DataPage,
});

const projectsMeetingRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/projects/$nodeId/meeting',
  component: MeetingPage,
});

const budgetRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/budget',
  component: BudgetOverviewPage,
});

const budgetBudgetsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/budget/budgets',
  component: BudgetsPage,
});

const budgetCategoriesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/budget/categories',
  component: BudgetCategoriesPage,
});

const budgetCategorizeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/budget/categorize',
  component: BudgetCategorizePage,
});

const budgetRulesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/budget/rules',
  component: BudgetRulesPage,
});

const budgetNetWorthRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/budget/net-worth',
  // Net worth moved onto the overview.
  beforeLoad: () => { throw redirect({ to: '/budget' }); },
});

const budgetSheetRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/budget/sheet-frame',
  component: SheetPage,
});

const budgetImportRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/budget/import',
  // Importing moved onto the overview; old links and bookmarks land there.
  beforeLoad: () => { throw redirect({ to: '/budget' }); },
});

const budgetConnectBankRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/budget/connect-bank',
  component: BudgetConnectBankPage,
});

const jobDetailRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/jobs/$jobId',
  component: JobsPage,
});

const tasksRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/tasks',
  validateSearch: (search: Record<string, unknown>) => ({
    task: typeof search['task'] === 'string' ? search['task'] : undefined,
  }),
  component: TasksPage,
});

const skillsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/tools',
  component: ToolsPage,
});

const agentsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/agents',
  component: AgentsPage,
});

const channelsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/channels',
  component: ChannelsPage,
});

const connectionsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/connections',
  component: ConnectionsPage,
});

const mcpSkillsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/mcp-skills',
  component: McpToolsPage,
});

const kgRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/kg',
  validateSearch: (search: Record<string, unknown>) => ({
    q: typeof search['q'] === 'string' ? search['q'] : undefined,
    node: typeof search['node'] === 'string' ? search['node'] : undefined,
    graph: search['graph'] === 'accounting' ? 'accounting' as const : undefined,
  }),
  component: KgPage,
});

// Memory → Documents (#1821). `path` opens the live document at a path; `id` opens a
// specific row, which is how archived documents (several may share a path) are addressed.
const documentsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/documents',
  validateSearch: (search: Record<string, unknown>) => ({
    path: typeof search['path'] === 'string' ? search['path'] : undefined,
    id: typeof search['id'] === 'string' ? search['id'] : undefined,
  }),
  component: DocumentsPage,
});

const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([
    dashboardRoute,
    chatRoute,
    projectsRoute,
    projectsVisionRoute,
    projectsRocksRoute,
    projectsTodosRoute,
    projectsIssuesRoute,
    projectsFilesRoute,
    projectsProFormaRoute,
    projectsScorecardRoute,
    projectsDataRoute,
    projectsMeetingRoute,
    setupRoute,
    contactsRoute,
    jobsRoute,
    booksRoute,
    booksExpensesRoute,
    budgetRoute,
    budgetBudgetsRoute,
    budgetCategoriesRoute,
    budgetCategorizeRoute,
    budgetRulesRoute,
    budgetImportRoute,
    budgetNetWorthRoute,
    budgetSheetRoute,
    budgetConnectBankRoute,
    jobDetailRoute,
    tasksRoute,
    skillsRoute,
    legacySkillsRedirect,
    agentsRoute,
    channelsRoute,
    connectionsRoute,
    mcpSkillsRoute,
    kgRoute,
    documentsRoute,
    systemRoute,
    settingsRoute.addChildren([
      personalityRoute,
      ghostwritingRoute,
      postureRoute,
      autonomyRoute,
      memoryRoute,
      historyRoute,
      systemSettingsRedirect,
      assistantRedirect,
      workspaceRedirect,
      skillsSettingsRedirect,
      agentsSettingsRedirect,
    ]),
  ]),
  loginRoute,
  secretCaptureRoute,
]);

export const router = createRouter({ routeTree });

// Drop a pending Ask Curia question once the principal lands anywhere but /chat (#2351).
router.subscribe('onResolved', ({ toLocation }) => noteResolvedPath(toLocation.pathname));

// Register router type for full type-safety on useNavigate, Link, etc.
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
