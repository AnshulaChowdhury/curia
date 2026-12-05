// http-adapter.ts — Fastify-based HTTP channel adapter.
//
// Serves the console, health, and session-authenticated APIs. Console chat is
// /api/chat/* (channel `web`). The bearer message routes (/api/messages) were
// removed (ADR-057). Uses the EventRouter so SSE does not leak bus subscribers.
//
// Endpoints called out here:
//   GET    /api/health          — system health check
//   GET    /api/agents/status   — agent registry snapshot
//
// The adapter subscribes to the bus at startup via EventRouter:
//   - 'channel' layer for outbound.message (respects permission model)
//   - 'system' layer for tool.invoke/tool.result (observability — documented
//     privilege escalation for the HTTP channel since SSE needs to stream these)

import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { EventBus } from '../../bus/bus.js';
import type { Logger } from '../../logger.js';
import type { Pool } from 'pg';
import type { AgentRegistry } from '../../agents/agent-registry.js';
import { bypassesBearerAuth, validateBearerToken } from './auth.js';
import { registerSecurityHeaders } from './security-headers.js';
import { EventRouter } from './event-router.js';
import type { SchedulerService } from '../../scheduler/scheduler-service.js';
import { HealthService } from '../../health/health-service.js';
import { DEFAULT_CONSOLE_EDIT_MAX_BYTES, DEFAULT_HEALTH_CONFIG } from '../../config.js';
import { healthRoutes } from './routes/health.js';
import { agentRoutes } from './routes/agents.js';
import { jobRoutes } from './routes/jobs.js';
import { JobRunHistory } from '../../scheduler/job-run-history.js';
import { antfarmRoutes } from './routes/antfarm.js';
import { activityRoutes } from './routes/activity.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { antfarmStaticRoutes } from './routes/antfarm-static.js';
import { antfarmAssetsRoutes } from './routes/antfarm-assets.js';
import { consoleRoutes } from './routes/console.js';
import { knowledgeGraphRoutes } from './routes/kg.js';
import { taskRoutes } from './routes/tasks.js';
import { ventureRoutes } from './routes/ventures.js';
import { ventureTractionRoutes } from './routes/ventures-traction.js';
import { ventureIssueRoutes } from './routes/ventures-issues.js';
import { IssueStore } from '../../ventures/issue-store.js';
import { ventureScorecardRoutes } from './routes/ventures-scorecard.js';
import { ventureMetricRoutes } from './routes/ventures-metrics.js';
import { ventureProposalRoutes } from './routes/ventures-proposals.js';
import { chatFileRoutes } from './routes/chat-files.js';
import { ventureFileRoutes } from './routes/ventures-files.js';
import { ventureProFormaRoutes } from './routes/ventures-pro-forma.js';
import { ProFormaStore } from '../../ventures/pro-forma/pro-forma-store.js';
import { VentureFileStore } from '../../ventures/file-store.js';
import { ChatFileStore } from '../../chat-files/chat-file-store.js';
import { VentureProposalStore } from '../../ventures/assistant/proposal-store.js';
import { MetricStore } from '../../ventures/metrics/metric-store.js';
import { MetricRunner } from '../../ventures/metrics/metric-runner.js';
import { QuickBooksConnector } from '../../ventures/metrics/quickbooks.js';
import type { SourceKind, MetricConnector } from '../../ventures/metrics/connector.js';
import { ScorecardStore } from '../../ventures/scorecard-store.js';
import { ventureMeetingRoutes } from './routes/ventures-meetings.js';
import { MeetingStore } from '../../ventures/meeting-store.js';
import { TractionStore } from '../../ventures/traction-store.js';
import { NodeStore } from '../../ventures/node-store.js';
import { VisionStore } from '../../ventures/vision-store.js';
import { contactRoutes } from './routes/contacts.js';
import { chatRoutes } from './routes/chat.js';
import { legacyKgAliasRoutes } from './routes/legacy-kg-aliases.js';
import { documentsRoutes } from './routes/documents.js';
import { identityRoutes } from './routes/identity.js';
import { executiveRoutes } from './routes/executive.js';
import { autonomyRoutes } from './routes/autonomy.js';
import { historyRoutes } from './routes/history.js';
import { HistoryRepo } from '../../audit/history-repo.js';
import {
  memoryRetentionRoutes,
  type MemoryRetentionSnapshot,
} from './routes/memory-retention.js';
import {
  RESTART_MAX,
  RESTART_WINDOW_MS,
  systemRoutes,
  type SystemSnapshot,
} from './routes/system.js';
import { registryRoutes } from './routes/registry.js';
import { channelRegistryRoutes } from './routes/channel-registry.js';
import { mcpRegistryRoutes } from './routes/mcp-registry.js';
import { vaultRoutes } from './routes/vault.js';
import { emailAccountsRoutes } from './routes/email-accounts.js';
import { secretCaptureRoutes } from './routes/secret-capture.js';
import { phoneInboxRoutes } from './routes/phone-inbox.js';
import { phoneMessageRoutes } from './routes/phone-message.js';
import { phoneBriefRoutes } from './routes/phone-brief.js';
import { phoneTriageRoutes } from './routes/phone-triage.js';
import { phoneTriagePreferenceRoutes } from './routes/phone-triage-preferences.js';
import { phoneUnsubscribeRoutes } from './routes/phone-unsubscribe.js';
import { loadUnsubscribeReader } from '../../phone-inbox/nylas-unsubscribe.js';
import { phoneInboxReadRoutes } from './routes/phone-inbox-read.js';
import { loadPhoneThreadMarker } from '../../phone-inbox/nylas-thread-marker.js';
import { phoneMailboxCategoryRoutes } from './routes/phone-mailbox-category.js';
import { mineOrganizations } from '../../contacts-import/organizations.js';
import { PgMailboxCategoryStore, type MailboxCategory } from '../../phone-inbox/mailbox-category-store.js';
import { loadTriageSource } from '../../inbox-triage/start.js';
import { phoneBooksRoutes } from './routes/phone-books.js';
import { quickbooksRoutes } from './routes/quickbooks.js';
import { inboxTriageRoutes } from './routes/inbox-triage.js';
import { contactsConnectionsRoutes } from './routes/contacts-connections.js';
import { contactsSourcesRoutes } from './routes/contacts-sources.js';
import { BRIDGES, bridgeVaultKeys } from '../../contacts-import/bridges.js';
import { contactsImportRunRoutes } from './routes/contacts-import-run.js';
import { ImportCleanupService, PgCleanupStore } from '../../contacts-import/cleanup-service.js';
import { ContactImportService } from '../../contacts-import/import-service.js';
import { PgImportStore } from '../../contacts-import/import-store.js';
import { PgRunStore } from '../../contacts-import/run-store.js';
import { PgFarmStore } from '../../contacts-import/farm-store.js';
import { MailboxFarmService } from '../../contacts-import/farm-service.js';
import { FarmFacade } from '../../contacts-import/farm-facade.js';
import { farmCollector, resolveFarmTarget } from '../../contacts-import/mailbox-contacts.js';
import { contactsFarmRoutes } from './routes/contacts-farm.js';
import { ContactsPullService, type Collector } from '../../contacts-import/pull-service.js';
import { fetchBridgeContacts } from '../../contacts-import/bridge-contacts.js';
import { ContactsImportToken } from '../../contacts-import/import-token.js';
import { PgExportStore } from '../../contacts-import/export-store.js';
import { contactsExportRoutes } from './routes/contacts-export.js';
import { PhoneInboxCache, PhoneInboxService } from '../../phone-inbox/phone-inbox-service.js';
import { loadPhoneInboxAccounts } from '../../phone-inbox/accounts.js';
import { loadPhoneMessageReader } from '../../phone-inbox/nylas-message.js';
import { QboConnection, qboSettingsFromEnv } from '../../quickbooks/qbo-connection.js';
import { BooksToken } from '../../quickbooks/books-token.js';
import { DriveInbox } from '../../books/drive-inbox.js';
import { UploadStore } from '../../books/upload-store.js';
import { booksMonitorRoutes } from './routes/books-monitor.js';
import { MonitorStore } from '../../books/monitor-store.js';
import { BooksNotifier } from '../../books/notifier.js';
import { booksInboxRoutes } from './routes/books-inbox.js';
import { booksBatchRoutes } from './routes/books-batches.js';
import { expenseReportRoutes } from './routes/expense-reports.js';
import { ExpenseStore } from '../../expenses/expense-store.js';
import { PaymentStore } from '../../expenses/payment-store.js';
import { ExpenseQboLists } from '../../expenses/qbo-lists.js';
import { ExpenseSender } from '../../expenses/qbo-send.js';
import { booksServiceFromEnv } from '../../books/books-service-client.js';
import { booksRunRoutes } from './routes/books-run.js';
import { budgetRoutes } from './routes/budget.js';
import { budgetBanksRoutes } from './routes/budget-banks.js';
import { budgetAccountsRoutes } from './routes/budget-accounts.js';
import { budgetLabelsRoutes } from './routes/budget-labels.js';
import { budgetTransferRoutes } from './routes/budget-transfers.js';
import { LabelStore } from '../../budget/label-store.js';
import { TransferStore } from '../../budget/transfer-store.js';
import { AccountStore } from '../../budget/accounts-store.js';
import { budgetSheetsRoutes } from './routes/budget-sheets.js';
import { SheetStore } from '../../budget/sheet-store.js';
import { budgetProposalRoutes } from './routes/budget-proposals.js';
import { budgetRuleProposalRoutes } from './routes/budget-rule-proposals.js';
import { budgetCommentRoutes } from './routes/budget-comments.js';
import { budgetSplitProposalRoutes } from './routes/budget-split-proposals.js';
import { CommentStore } from '../../budget/comment-store.js';
import { SplitProposalStore } from '../../budget/split-proposals.js';
import { RuleProposalStore } from '../../budget/rule-proposals.js';
import { ProposalStore } from '../../budget/proposal-store.js';
import { NetWorthProjector } from '../../budget/projection.js';
import { BudgetStore } from '../../budget/budget-store.js';
import { booksGraphRoutes } from './routes/books-graph.js';
import { GraphSnapshotStore } from '../../books/graph-store.js';
import { BatchStore } from '../../books/batch-store.js';
import { setupRoutes } from './routes/setup.js';
import { smsWebhookRoutes } from '../sms/webhook-route.js';
import { SmsWebhookBridge } from '../sms/webhook-bridge.js';
import { voiceSessionRoutes } from '../voice/session-routes.js';
import { VoiceSessionBridge } from '../voice/session-bridge.js';
import type { OfficeIdentityService } from '../../identity/service.js';
import type { ExecutiveProfileService } from '../../executive/service.js';
import type { ContactService } from '../../contacts/contact-service.js';
import type { AutonomyService } from '../../autonomy/autonomy-service.js';
import { type SessionStore } from './session-auth.js';
import type { Channel } from '../channel.js';
import type { AuditLogRepo } from '../../audit/audit-log-repo.js';
import { DEFAULT_SCRATCH_DOC_TTL_DAYS } from '../../agents/document-workspace.js';

/**
 * Minimal HealthService for boot paths where a full HealthService wasn't provided
 * (e.g. test startup or degraded initialization). Only the db probe works;
 * all others are skipped because the optional adapter deps are absent.
 */
function createFallbackHealthService(pool: Pool, logger: Logger): HealthService {
  return new HealthService({
    db: pool,
    bus: null as never,    // bus not available here — bus check will report skipped/fail
    logger,
    scheduler: { lastTickAt: null },
    mcpSessions: [],
    modelRoutingConfig: {
      tiers: { fast: { model: '' }, standard: { model: '' }, powerful: { model: '' } },
      default_tier: 'standard',
    },
    config: DEFAULT_HEALTH_CONFIG,
  } as never);
}

export interface HttpAdapterConfig {
  /** The owner's IANA timezone: which month is next, for the budget's net-worth projection. */
  timezone?: string;
  bus: EventBus;
  logger: Logger;
  pool: Pool;
  agentRegistry: AgentRegistry;
  port: number;
  apiToken: string | undefined;
  webAppBootstrapSecret: string | undefined;
  appOrigin: string | undefined;
  agentNames: string[];
  toolNames: string[];
  schedulerService?: SchedulerService;
  healthService?: HealthService;
  identityService?: OfficeIdentityService;
  executiveProfileService?: ExecutiveProfileService;
  contactService: ContactService;
  /** Backs POST /api/kg/nodes/merge and GET /api/kg/nodes/:id/merge-candidates (#2233). */
  nodeMergeService?: import('../../kg-merge/service.js').NodeMergeApi;
  autonomyService?: AutonomyService;
  registryService?: import('../../registry/registry-service.js').RegistryService;
  /** Backs the /api/registry/channels/* routes (channel install/enable lifecycle). Mounted
   *  only when webAppBootstrapSecret is also configured. */
  channelRegistryService?: import('../../registry/channel-registry-service.js').ChannelRegistryService;
  /** Backs the /api/registry/mcp/* routes (MCP server install/enable lifecycle).
   *  Mounted only when webAppBootstrapSecret is also configured. */
  mcpRegistryService?: import('../../registry/mcp-registry-service.js').McpRegistryService;
  /** Backs the /api/vault/* routes (secrets status + skill-secret entry). Mounted only
   *  alongside registryService, which scopes which secret names may be written. */
  secretsService?: import('../../secrets/secrets-service.js').SecretsService;
  /** The process's one QuickBooks connection (ADR-060). Built here when absent, which only tests rely on. */
  qboConnection?: import('../../quickbooks/qbo-connection.js').QboConnection;
  /** Backs GET /phone/brief, the Command Hub morning brief. Mounted only when the secrets vault is also available. */
  phoneBrief?: import('../../phone-brief/brief-service.js').PhoneBriefService;
  /** Unsorted mail for the phone's review cards (GET/POST /phone/triage/review). */
  triageItems?: import('../../inbox-triage/item-store.js').PgTriageStore;
  /** What the owner told triage to remember about senders (saved from the phone's review cards). */
  triagePreferences?: import('../../inbox-triage/preference-store.js').PgPreferenceStore;
  /** Remembers senders the owner unsubscribed from, so triage can repeat the request if they keep mailing. */
  triageUnsubscribes?: import('../../inbox-triage/unsubscribe-store.js').PgUnsubscribeStore;
  /** Backs the Inbox triage form on Settings → API connections (restarts the watcher on save). */
  inboxTriage?: import('../../inbox-triage/controller.js').InboxTriageController;
  /** The books deadline/heartbeat monitor (FR-INT-5/7); started in index.ts, routes mounted here. */
  booksMonitor?: import('../../books/monitor.js').BooksMonitor;
  /** Runs the books pipeline in Curia (POST /api/books/run); absent when the books service is not configured. */
  booksRunner?: import('../../books/books-runner.js').BooksRunner;
  /** Plaid bank links for the personal budget; absent when the vault is not available. */
  budgetBanks?: { sync: import('../../budget/bank-sync.js').BankSync; plaid: import('../../budget/plaid-client.js').PlaidClient; phones: import('../../budget/bank-phones.js').BankPhones };
  /** Category suggestions for the budget; without it the suggest route answers 503. */
  budgetCategoriser?: import('../../budget/categoriser.js').BudgetCategoriser;
  /** Backs the public /api/secret-capture/* routes (one-time tokenized secret capture, #971).
   *  Token-authed, so mounted independently of the bootstrap secret. */
  secretCaptureService?: import('../../secrets/secret-capture-service.js').SecretCaptureService;
  /**
   * True when the process booted without a principal contact and is running in
   * setup-required mode (email + Signal adapters are skipped until restart).
   * Drives the externalAdaptersPending flag on GET /api/setup/status so the
   * frontend can prompt the operator to restart once setup is complete.
   * Captured at boot; never changes over the process lifetime.
   */
  setupRequiredAtBoot: boolean;
  /**
   * ISO timestamp captured at the very start of main() so the wizard's post-
   * setup polling loop can detect a process restart (the value changes after
   * the supervisor brings the new process up). Exposed via GET /api/setup/status.
   */
  bootStartedAt: string;
  /**
   * Constrained LLM access for POST /api/setup/suggest-name (wizard starter-name
   * suggestion, #799). Optional — the endpoint degrades to "unavailable" when absent.
   */
  infraLlmService?: import('../../skills/infra-llm.js').InfraLlmService;
  /**
   * KG fact store for principal profile endpoints (#392). Optional — only available
   * when OPENAI_API_KEY is configured (entity memory requires embeddings). Passed
   * through to setupRoutes; working-hours fact storage is skipped gracefully when absent
   * (timezone/email/name writes still succeed).
   */
  entityMemory?: import('../../memory/entity-memory.js').EntityMemory;
  /** Backs GET /api/antfarm/timeline (replay window queries). */
  auditLogRepo?: AuditLogRepo;
  /** Backs GET /api/activity, the console home's job-level feed (#2251). */
  activityFeed?: import('../../activity/activity-service.js').ActivityFeedSource;
  /** Backs the principal home: waiting items, stats, histogram, bullpen (#2340). */
  briefing?: import('../../dashboard/briefing-service.js').BriefingService;
  /** Status changes on PATCH /api/tasks/:id go through TaskRepo (#2340). */
  taskRepo?: import('../../db/task-repo.js').TaskRepo;
  /**
   * Telnyx SMS webhook bridge — HttpAdapter mounts POST /api/webhooks/telnyx/sms
   * and delegates to the handler installed by SmsAdapter.start() (ADR-036).
   */
  smsWebhookBridge?: import('../sms/webhook-bridge.js').SmsWebhookBridge;
  /**
   * Effective boot-time KG/memory retention knobs for GET /api/memory/retention
   * (console Memory settings, #1376). Read-only snapshot — not hot-reloaded.
   */
  memoryRetention?: MemoryRetentionSnapshot;
  /**
   * OKF working-document store for the console Memory → Documents page (#1821).
   * Mounted only alongside the bootstrap secret, like the KG routes.
   */
  workingDocsRepo?: import('../../db/working-docs-repo.js').WorkingDocsRepo;
  /** `documentWorkspace.consoleEditMaxBytes` — documents above it are read-only in the console (#1822). */
  documentsEditMaxBytes?: number;
  /**
   * Read-only system/environment snapshot for GET /api/system (console System
   * settings, #1376). Boot-time facts only — version, runtime, timezone, models.
   */
  system?: SystemSnapshot;
  /**
   * Triggers graceful process shutdown for POST /api/system/restart (#1765).
   * Defaults to SIGTERM so the existing shutdown(0) handler in src/index.ts
   * runs. Tests inject a spy to avoid killing the process.
   */
  scheduleShutdown?: () => void;
  /**
   * Voice session bridge — HttpAdapter mounts /api/voice/* and delegates to the
   * handler installed by VoiceAdapter.start() (ADR-037).
   */
  voiceSessionBridge?: import('../voice/session-bridge.js').VoiceSessionBridge;
}

export class HttpAdapter implements Channel {
  readonly name = 'http';
  readonly isToggleable = false;
  private app: FastifyInstance;
  /** The scorecard's data sources and the runner that reads them (ADR-092); set up with the Projects routes. */
  private metricStore: MetricStore | null = null;
  private metricRunner: MetricRunner | null = null;
  private config: HttpAdapterConfig;
  private eventRouter: EventRouter;

  constructor(config: HttpAdapterConfig) {
    this.config = config;
    this.eventRouter = new EventRouter(config.logger);
    this.app = Fastify({
      logger: false, // We use our own pino logger, not Fastify's built-in
      bodyLimit: 64 * 1024, // 64 KiB — generous for chat messages, prevents abuse
    });
  }

  async start(): Promise<void> {
    const {
      bus,
      logger,
      pool,
      agentRegistry,
      port,
      apiToken,
      webAppBootstrapSecret,
      appOrigin,
    } = this.config;

    // Register shared bus subscriptions BEFORE starting the server.
    // One subscriber per event type, dispatches to HTTP clients via Maps/Sets.
    this.eventRouter.setupSubscriptions(bus);

    // Cookie parsing — required for the KG session cookie auth flow.
    await this.app.register(cookie);

    // Rate limiting — global baseline, with tighter per-route overrides on auth endpoints.
    // Prevents brute-force against the bootstrap secret and general DoS.
    await this.app.register(rateLimit, {
      max: 200,
      timeWindow: '1 minute',
    });

    // CORS — restricted to APP_ORIGIN in production; disabled (no ACAO header) in dev.
    // 'origin: false' means Fastify sends no Access-Control-Allow-Origin header,
    // which is safe for same-origin browser requests on localhost.
    await this.app.register(cors, {
      origin: appOrigin ?? false,
      credentials: true, // needed so the browser sends the session cookie cross-origin
    });

    // Baseline security headers (X-Content-Type-Options: nosniff) on every response.
    // Implemented as an onSend hook, so it covers replies short-circuited by the cors /
    // rate-limit plugins above (preflight OPTIONS, 429) and the auth 401 below alike —
    // hook registration order does not affect onSend coverage.
    registerSecurityHeaders(this.app);

    // Auth hook — runs before every request
    this.app.addHook('onRequest', async (request, reply) => {
      // routeOptions.url is the registered pattern (e.g. '/assets/index-CU1g6HdR.js' or '/*').
      // request.url is the actual request path (with query string).
      const routeUrl = request.routeOptions.url ?? '';

      // Non-API routes are the console app (static assets, SPA pages, /auth) — no bearer auth.
      //
      // @fastify/static v9 with wildcard:false scans consoleDist at startup and registers
      // an individual Fastify route per file (e.g. /assets/index-CU1g6HdR.js). These exact
      // paths don't match a '/*' check, so we gate on isApiPath() instead.
      //
      // We also check request.url as a fallback: the console '/*' catch-all absorbs GET
      // requests to unregistered paths (e.g. GET /api/nonexistent, GET /api). Without
      // the request.url check, those get routeUrl='/*', skip auth, and silently return
      // the React app HTML. Checking the actual URL keeps unregistered /api paths enforced.
      //
      // isApiPath matches '/api' exactly and '/api/...' — avoids false positives like
      // '/api-docs' while catching the bare '/api' case that startsWith('/api/') misses.
      const isApiPath = (p: string) => p === '/api' || p.startsWith('/api/');
      const requestPath = (request.url ?? '').split('?')[0] ?? '';
      if (!isApiPath(routeUrl) && !isApiPath(requestPath)) return;

      // Session-cookie, capability-token and webhook-signature routes authenticate
      // themselves and bypass bearer token enforcement. A new console route must be
      // added to the list in auth.ts, or this hook rejects it before assertSecret runs.
      if (bypassesBearerAuth(routeUrl)) return;

      if (!validateBearerToken(request.headers.authorization, apiToken)) {
        // Audit-log the failure: IP, route, and whether a token was even provided.
        // Never log the token value — only that it was present and wrong vs absent.
        const reason = request.headers.authorization ? 'invalid_token' : 'missing_token';
        logger.warn({ ip: request.ip, route: routeUrl, reason }, 'HTTP auth failed');
        return reply.status(401).send({ error: 'Unauthorized — provide a valid Bearer token' });
      }
    });

    // Shared session store — used by both KG and identity routes to validate browser sessions.
    // Sessions are set by POST /auth (KG routes) and verified by both route registrations.
    // Map keys are SHA-256 hashes of the raw token (matching the DB column).
    const sessions: SessionStore = new Map();

    // Restore active sessions from Postgres so existing browser tabs survive a process restart.
    // Only rows that haven't expired yet are loaded; the cookie expiry on the client enforces the
    // 24-hour TTL independently, so there's no risk of surfacing stale sessions here.
    try {
      const { rows } = await pool.query<{ token_hash: string; expires_at: Date }>(
        'SELECT token_hash, expires_at FROM sessions WHERE expires_at > NOW()',
      );
      for (const row of rows) {
        sessions.set(row.token_hash, row.expires_at.getTime());
      }
      if (rows.length > 0) {
        logger.info({ count: rows.length }, 'Restored sessions from Postgres');
      }
    } catch (err) {
      // 42P01 = undefined_table: migration 047 has not been applied yet. Log and continue so
      // operators see an actionable message; logins will fail until the migration runs.
      if ((err as { code?: string }).code === '42P01') {
        logger.error({ err }, 'Session table does not exist — run pending migrations; logins unavailable until migration 047 is applied');
      } else {
        // Any other error (bad credentials, connectivity) means we cannot guarantee sessions
        // are restored. Fail fast so the process is restarted into a clean state rather than
        // silently dropping every persisted session.
        logger.error({ err }, 'Failed to restore sessions from Postgres');
        throw err;
      }
    }

    // In-flight guard: if Postgres is slow and a prune DELETE takes longer than 60 s, the next
    // interval tick would launch a second concurrent DELETE against the same pool, eventually
    // exhausting connections. Skip the DB prune for this tick if one is already running.
    let isPruning = false;
    // Separate in-flight guard for the secret-capture token sweep (#971). Without it, a
    // DELETE that stalls (e.g. on a table lock) would let every 60s tick enqueue another
    // query against the same pool, piling up work and exhausting connections — the same
    // overlap the sessions guard prevents for its own DELETE.
    let isPruningCaptureTokens = false;
    const pruneInterval = setInterval(() => {
      const now = Date.now();
      for (const [tokenHash, expiresAt] of sessions) {
        if (now > expiresAt) sessions.delete(tokenHash);
      }

      // Prune expired secret-capture tokens. These rows hold only a hash + metadata (no secret
      // value), but expired tokens accumulate unbounded without a sweep. Guarded independently
      // of the session prune so neither can block or skip the other.
      if (this.config.secretCaptureService && !isPruningCaptureTokens) {
        isPruningCaptureTokens = true;
        pool.query('DELETE FROM secret_capture_tokens WHERE expires_at < NOW()')
          .catch((err: unknown) => {
            logger.error({ err }, 'Secret-capture token prune DELETE failed');
          })
          .finally(() => { isPruningCaptureTokens = false; });
      }

      if (isPruning) return;
      isPruning = true;
      pool.query('DELETE FROM sessions WHERE expires_at < NOW()')
        .catch((err: unknown) => {
          logger.error({ err }, 'Session prune DELETE failed — Postgres session storage may be unavailable');
        })
        .finally(() => { isPruning = false; });
    }, 60_000);
    pruneInterval.unref();

    await this.app.register(healthRoutes, {
      healthService: this.config.healthService ?? createFallbackHealthService(pool, logger),
      logger,
    });
    await this.app.register(agentRoutes, { agentRegistry });

    if (this.config.schedulerService) {
      // Job routes use session-cookie auth (same as KG routes) so the dashboard can
      // access them without a Bearer token. webAppBootstrapSecret may be undefined when
      // the web UI is disabled; assertSecret will return 503 in that case.
      await this.app.register(jobRoutes, {
        schedulerService: this.config.schedulerService,
        webAppBootstrapSecret,
        sessions,
        // Needed so console-created jobs carry principal lineage (#1127).
        contactService: this.config.contactService,
        runHistory: new JobRunHistory(pool),
        logger,
      });
    }

    if (this.config.auditLogRepo) {
      await this.app.register(antfarmRoutes, {
        auditLogRepo: this.config.auditLogRepo,
        eventRouter: this.eventRouter,
        webAppBootstrapSecret,
        sessions,
        logger,
      });
    }

    if (this.config.activityFeed) {
      await this.app.register(activityRoutes, {
        activity: this.config.activityFeed,
        webAppBootstrapSecret,
        sessions,
        logger,
      });
    }

    if (webAppBootstrapSecret && this.config.briefing) {
      await this.app.register(dashboardRoutes, {
        briefing: this.config.briefing,
        webAppBootstrapSecret,
        sessions,
        logger,
      });
    }

    // Licensed Ant Farm art — auth-gated so LimeZu sheets are never world-downloadable.
    // Independent of auditLogRepo: art serving does not need the timeline data source.
    await this.app.register(antfarmAssetsRoutes, {
      webAppBootstrapSecret,
      sessions,
    });

    // Identity routes — only registered when the bootstrap secret is configured.
    // Uses the same auth pattern as KG routes (x-web-bootstrap-secret header).
    if (webAppBootstrapSecret && this.config.identityService) {
      await this.app.register(identityRoutes, {
        identityService: this.config.identityService,
        webAppBootstrapSecret,
        sessions,
        pool,
      });
    }

    // Setup routes — onboarding wizard backend (issue #771). Same session-cookie
    // auth as identity routes, registered alongside them so the wizard can call
    // both without separate auth paths. Skipped when the bootstrap secret is
    // unset (no web UI configured, no wizard to back).
    if (webAppBootstrapSecret) {
      await this.app.register(setupRoutes, {
        webAppBootstrapSecret,
        sessions,
        pool,
        logger,
        setupRequiredAtBoot: this.config.setupRequiredAtBoot,
        bootStartedAt: this.config.bootStartedAt,
        // Inject the actual exit trigger here rather than have setup.ts call
        // process.exit directly; this keeps the route handler unit-testable
        // and keeps the "kill the process" capability narrowly scoped.
        //
        // No .unref() on the timer: the whole point of this scheduled exit is
        // to be the forcing function that brings the process down so the
        // supervisor can boot it fresh. .unref() would let Node exit early
        // (defeating the explicit exit), or — worse — let the process hang
        // if some other ref is keeping the loop alive and the timer never
        // fires. The 500ms delay is short enough that the active ref doesn't
        // meaningfully prolong a healthy shutdown.
        scheduleProcessExit: (delayMs) => {
          setTimeout(() => process.exit(0), delayMs);
        },
        infraLlmService: this.config.infraLlmService,
        contactService: this.config.contactService,
        entityMemory: this.config.entityMemory,
      });
    }

    // Executive profile routes — same auth pattern as identity routes.
    // Only registered when the service is available (non-fatal initialization).
    if (webAppBootstrapSecret && this.config.executiveProfileService) {
      await this.app.register(executiveRoutes, {
        executiveProfileService: this.config.executiveProfileService,
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Autonomy routes — same session-auth pattern as identity/executive routes.
    if (webAppBootstrapSecret && this.config.autonomyService) {
      await this.app.register(autonomyRoutes, {
        autonomyService: this.config.autonomyService,
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Everything agents did, for Settings → History (ADR-072).
    if (webAppBootstrapSecret) {
      await this.app.register(historyRoutes, {
        history: new HistoryRepo(pool),
        webAppBootstrapSecret,
        sessions,
        logger,
      });
    }

    // Memory retention (read-only) — console Memory settings page (#1376).
    if (webAppBootstrapSecret && this.config.memoryRetention) {
      await this.app.register(memoryRetentionRoutes, {
        retention: this.config.memoryRetention,
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Documents — console Memory → Documents page over the OKF store (#1821).
    if (webAppBootstrapSecret && this.config.workingDocsRepo) {
      await this.app.register(documentsRoutes, {
        workingDocs: this.config.workingDocsRepo,
        logger,
        webAppBootstrapSecret,
        sessions,
        // Same effective value DreamEngine purges with, so the derived expiry is honest.
        scratchTtlDays: this.config.memoryRetention?.scratchTtlDays ?? DEFAULT_SCRATCH_DOC_TTL_DAYS,
        editMaxBytes: this.config.documentsEditMaxBytes ?? DEFAULT_CONSOLE_EDIT_MAX_BYTES,
        bus,
      });
    }

    // System snapshot + restart — console System page (#1376, #1765).
    if (webAppBootstrapSecret && this.config.system) {
      const auditLogRepo = this.config.auditLogRepo;
      await this.app.register(systemRoutes, {
        system: this.config.system,
        webAppBootstrapSecret,
        sessions,
        bus,
        logger,
        // SIGTERM is the same path Docker stop / `docker restart` already take
        // (`process.on('SIGTERM', () => void shutdown())` in src/index.ts).
        scheduleShutdown: this.config.scheduleShutdown ?? (() => {
          process.kill(process.pid, 'SIGTERM');
        }),
        // Durable half of the 3/5min restart cap: count system.restart rows in
        // audit_log so the window survives the process exit Fastify's in-memory
        // limiter does not. Skip when the repo is not wired (tests).
        countRecentRestarts: auditLogRepo
          ? async () => {
              const page = await auditLogRepo.findByEventTypes(['system.restart'], {
                from: new Date(Date.now() - RESTART_WINDOW_MS),
                limit: RESTART_MAX,
              });
              return page.rows.length;
            }
          : undefined,
      });
    }

    // Registry routes — session-auth for the skill/agent management UI.
    if (webAppBootstrapSecret && this.config.registryService) {
      await this.app.register(registryRoutes, {
        registryService: this.config.registryService,
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Vault routes — secrets status + credential entry for skill and MCP console UIs.
    // Mounted whenever either the skill registry OR the MCP registry is present, so the
    // credential-save endpoint works for MCP-only deployments (without a skill registry).
    if (
      webAppBootstrapSecret &&
      this.config.secretsService &&
      (this.config.registryService || this.config.mcpRegistryService)
    ) {
      await this.app.register(vaultRoutes, {
        secretsService: this.config.secretsService,
        registryService: this.config.registryService,
        mcpRegistryService: this.config.mcpRegistryService,
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Channel registry routes — the channel install/enable lifecycle for the console UI.
    // Independent of the skill/agent registryService, so guarded only on the bootstrap
    // secret + its own service.
    if (webAppBootstrapSecret && this.config.channelRegistryService) {
      await this.app.register(channelRegistryRoutes, {
        channelRegistryService: this.config.channelRegistryService,
        webAppBootstrapSecret,
        sessions,
      });
    }

    // MCP registry routes — the MCP server install/enable lifecycle for the console UI.
    // Guards on the bootstrap secret + its own service, same pattern as channel registry.
    if (webAppBootstrapSecret && this.config.mcpRegistryService) {
      await this.app.register(mcpRegistryRoutes, {
        mcpRegistryService: this.config.mcpRegistryService,
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Email accounts routes — CRUD for the email_accounts table + per-account Nylas
    // grant writes. Requires the bootstrap secret + secretsService (to write grant IDs
    // to the vault). The /api/registry/* auth bypass in the onRequest hook above covers
    // these routes so they never reach the Bearer-token gate.
    if (webAppBootstrapSecret && this.config.secretsService) {
      await this.app.register(emailAccountsRoutes, {
        pool,
        secretsService: this.config.secretsService,
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Only register console session-authed routes when the secret is configured —
    // if unset, the routes don't exist at all (404) rather than leaking a 503 that
    // reveals the feature exists. Tasks/contacts/chat live under /api/* (#872);
    // /api/kg/* keeps graph primitives only.
    if (webAppBootstrapSecret) {
      // secureCookies: true only when serving over HTTPS (i.e. APP_ORIGIN is https://).
      // In local dev (no APP_ORIGIN), cookies are set without the Secure flag so they
      // work on plain http://localhost.
      const secureCookies = appOrigin?.startsWith('https://') ?? false;
      const consoleBase = { pool, logger, webAppBootstrapSecret, sessions };
      await this.app.register(knowledgeGraphRoutes, {
        ...consoleBase,
        secureCookies,
        contactService: this.config.contactService,
        nodeMergeService: this.config.nodeMergeService,
      });
      await this.app.register(taskRoutes, {
        ...consoleBase,
        contactService: this.config.contactService,
        taskRepo: this.config.taskRepo,
      });
      // Projects: the owner's businesses and their visions (ADR-085). Plain stores on the pool; no agent can reach them.
      await this.app.register(ventureRoutes, {
        logger, nodes: new NodeStore(pool), vision: new VisionStore(pool), webAppBootstrapSecret, sessions,
      });
      // Goals, rocks and their tasks make manual-only tasks through the task repository (ADR-087).
      // Files the owner attaches in the web chat (a business plan, a pro forma): kept 7 days unless filed to a business.
      await this.app.register(chatFileRoutes, { logger, files: new ChatFileStore(pool, logger), webAppBootstrapSecret, sessions });
      // A business's own files, on its Files tab (ADR-097).
      await this.app.register(ventureFileRoutes, { logger, files: new VentureFileStore(pool), webAppBootstrapSecret, sessions });
      // A business's pro forma: assumptions, the three statements built from them, and the workbook (ADR-099).
      await this.app.register(ventureProFormaRoutes, { logger, proForma: new ProFormaStore(pool), webAppBootstrapSecret, sessions });
      if (this.config.taskRepo) {
        const traction = new TractionStore(pool, this.config.taskRepo, this.config.timezone ?? 'UTC');
        await this.app.register(ventureTractionRoutes, { logger, traction, webAppBootstrapSecret, sessions });
        // The issues list (ADR-088); a to-do made from an issue goes through the same store.
        const issueStore = new IssueStore(pool);
        await this.app.register(ventureIssueRoutes, { logger, issues: issueStore, traction, webAppBootstrapSecret, sessions });
        // The weekly scorecard (ADR-089); a week that misses its target can raise an issue.
        // Data sources (ADR-092): the scorecard checks a pulled measurable against them; they are connected below, where QuickBooks is.
        this.metricStore = new MetricStore(pool);
        const scorecard = new ScorecardStore(pool, issueStore, this.config.timezone ?? 'UTC', this.metricStore);
        await this.app.register(ventureScorecardRoutes, { logger, scorecard, webAppBootstrapSecret, sessions });
        // The weekly meeting (ADR-090) reads the scorecard, rocks, to-dos and issues, and changes none of them.
        // What the assistant proposes waits for the owner's answer here (ADR-096).
        await this.app.register(ventureProposalRoutes, {
          logger, proposals: new VentureProposalStore(pool, this.config.taskRepo, logger, this.config.timezone ?? 'UTC'), webAppBootstrapSecret, sessions,
        });
        await this.app.register(ventureMeetingRoutes, {
          logger, meetings: new MeetingStore(pool, scorecard, traction, this.config.timezone ?? 'UTC'), webAppBootstrapSecret, sessions,
        });
      }
      await this.app.register(contactRoutes, {
        ...consoleBase,
        contactService: this.config.contactService,
      });
      // Chat reuses the shared EventRouter subscriptions set up above so we don't
      // leak per-request bus subscribers (POST /api/chat/messages, GET /api/chat/stream).
      await this.app.register(chatRoutes, {
        ...consoleBase,
        bus,
        eventRouter: this.eventRouter,
      });
      // One-release 308 aliases so a stale console tab keeps working across deploy (#872).
      await this.app.register(legacyKgAliasRoutes);
    }

    // Voice session mint/end routes are always mounted. GET /api/voice/status reports
    // enabled=false until VoiceAdapter.start() installs the handler; create/end still
    // require the same console session auth as KG routes.
    await this.app.register(voiceSessionRoutes, {
      bridge: this.config.voiceSessionBridge ?? new VoiceSessionBridge(),
      logger,
      webAppBootstrapSecret,
      sessions,
      contactService: this.config.contactService,
    });

    // Secret-capture routes (#971) — public, token-authed form for agent-initiated secret
    // capture. Independent of the bootstrap secret: the single-use token IS the credential,
    // and the routes are exempted from bearer auth in the onRequest hook above. Registered
    // before the console wildcard so /api/secret-capture/* resolves to the API, not the SPA.
    if (this.config.secretCaptureService) {
      await this.app.register(secretCaptureRoutes, {
        secretCaptureService: this.config.secretCaptureService,
        logger,
        // Pass the bus so a successful redeem publishes secret.captured for agent resume (#972).
        bus,
      });
    }

    // Phone inbox (Command Hub launcher) — outside /api, with its own single-purpose token read from
    // the vault per request. Needs the vault; without it the route isn't mounted.
    if (this.config.secretsService) {
      const secrets = this.config.secretsService;
      // Lives as long as the process: remembers each mailbox's last good answer and any rate-limit cool-down.
      const phoneInboxCache = new PhoneInboxCache();
      await this.app.register(phoneInboxRoutes, {
        logger,
        getToken: () => secrets.get('phone_inbox_token'),
        getService: async () => new PhoneInboxService(await loadPhoneInboxAccounts(secrets), logger, undefined, phoneInboxCache),
        // The assistant's name for the phone's morning-brief row. A failure here must not break the inbox answer.
        getAssistantName: () => {
          try {
            return this.config.identityService?.get().assistant.name ?? null;
          } catch (err) {
            logger.warn({ err }, 'phone-inbox: could not read the assistant name');
            return null;
          }
        },
      });
      // The phone marks threads seen; this marks them read in the mailbox (and only that). Same token.
      await this.app.register(phoneInboxReadRoutes, {
        logger,
        getToken: () => secrets.get('phone_inbox_token'),
        getMarker: (account) => loadPhoneThreadMarker(secrets, account),
        invalidate: (account) => { phoneInboxCache.good.delete(account); },
      });
      // Which mailbox is Work or Personal, reported by the phone (the source of truth). Same token as /phone/inbox.
      await this.app.register(phoneMailboxCategoryRoutes, {
        logger,
        getToken: () => secrets.get('phone_inbox_token'),
        store: new PgMailboxCategoryStore(pool),
      });
      // The text of one email, for the phone's email page. Same token as /phone/inbox.
      await this.app.register(phoneMessageRoutes, {
        logger,
        getToken: () => secrets.get('phone_inbox_token'),
        getReader: (account) => loadPhoneMessageReader(secrets, account),
      });
      // The transactions waiting for the owner (books), as cards for the phone. Same token; read-only.
      await this.app.register(phoneBooksRoutes, {
        logger,
        getToken: () => secrets.get('phone_inbox_token'),
        batches: new BatchStore(pool),
      });
      // The morning brief. Same token as /phone/inbox.
      if (this.config.phoneBrief) {
        await this.app.register(phoneBriefRoutes, {
          logger,
          getToken: () => secrets.get('phone_inbox_token'),
          service: this.config.phoneBrief,
        });
      }
      // Unsubscribe from a newsletter, from the phone's email page. Same token.
      await this.app.register(phoneUnsubscribeRoutes, {
        logger,
        getToken: () => secrets.get('phone_inbox_token'),
        getReader: (account) => loadUnsubscribeReader(secrets, account),
        ...(this.config.triageUnsubscribes
          ? { onUnsubscribed: (account, sender) => this.config.triageUnsubscribes!.record(account, sender) }
          : {}),
      });
      // Mail triage could not sort, as cards the owner can categorise from the phone.
      if (this.config.triageItems) {
        await this.app.register(phoneTriageRoutes, {
          logger,
          getToken: () => secrets.get('phone_inbox_token'),
          store: this.config.triageItems,
          getSource: (account) => loadTriageSource(secrets, account),
        });
      }
      if (this.config.triagePreferences) {
        await this.app.register(phoneTriagePreferenceRoutes, {
          logger,
          getToken: () => secrets.get('phone_inbox_token'),
          store: this.config.triagePreferences,
        });
      }
    }
    // Telnyx SMS webhook — always mounted; SmsAdapter installs the handler on start.
    // Authenticates via Ed25519 (bearer-exempt above). Returns 503 when SMS is not started.
    await this.app.register(smsWebhookRoutes, {
      bridge: this.config.smsWebhookBridge ?? new SmsWebhookBridge(),
      logger,
    });

    // Ant Farm SPA — registered before the console wildcard so /antfarm/* resolves
    // to this static bundle instead of the console /* fallback.
    await this.app.register(antfarmStaticRoutes);

    // Books (MowMow bookkeeping) — QuickBooks connection and the narrow API the Mac mini uses. Curia holds the
    // QuickBooks tokens in the vault; the books token (BOOKS_API_TOKEN) reaches these routes only.
    if (this.config.secretsService) {
      // One connection for everything here: QuickBooks rotates the refresh token on every refresh.
      const qbo = this.config.qboConnection ?? new QboConnection(qboSettingsFromEnv(), this.config.secretsService, logger);
      await this.app.register(quickbooksRoutes, {
        logger,
        connection: qbo,
        booksToken: new BooksToken(this.config.secretsService),
        webAppBootstrapSecret,
        sessions,
      });
      await this.app.register(booksInboxRoutes, {
        logger,
        driveInbox: new DriveInbox(this.config.secretsService),
        uploads: new UploadStore(pool),
        booksToken: new BooksToken(this.config.secretsService),
        webAppBootstrapSecret,
        sessions,
      });
      if (this.config.booksMonitor) {
        await this.app.register(booksMonitorRoutes, {
          logger,
          store: new MonitorStore(pool),
          monitor: this.config.booksMonitor,
          notifier: new BooksNotifier(this.config.secretsService, logger),
          booksToken: new BooksToken(this.config.secretsService),
          webAppBootstrapSecret,
          sessions,
        });
      }
      const projector = new NetWorthProjector(new BudgetStore(pool), new AccountStore(pool), this.config.timezone ?? 'UTC');
      await this.app.register(budgetRoutes, { logger, store: new BudgetStore(pool), projector, categoriser: this.config.budgetCategoriser, webAppBootstrapSecret, sessions });
      await this.app.register(budgetAccountsRoutes, { logger, accounts: new AccountStore(pool), webAppBootstrapSecret, sessions });
      await this.app.register(budgetLabelsRoutes, { logger, labels: new LabelStore(pool), webAppBootstrapSecret, sessions });
      await this.app.register(budgetTransferRoutes, { logger, transfers: new TransferStore(pool, new BudgetStore(pool)), webAppBootstrapSecret, sessions });
      await this.app.register(budgetSheetsRoutes, { logger, sheets: new SheetStore(pool), webAppBootstrapSecret, sessions });
      await this.app.register(budgetRuleProposalRoutes, { logger, proposals: new RuleProposalStore(pool), webAppBootstrapSecret, sessions });
      await this.app.register(budgetCommentRoutes, { logger, comments: new CommentStore(pool), webAppBootstrapSecret, sessions });
      await this.app.register(budgetSplitProposalRoutes, { logger, splits: new SplitProposalStore(pool), webAppBootstrapSecret, sessions });
      await this.app.register(budgetProposalRoutes, { logger, proposals: new ProposalStore(pool), projector, webAppBootstrapSecret, sessions });
      if (this.config.budgetBanks) {
        await this.app.register(budgetBanksRoutes, { logger, ...this.config.budgetBanks, webAppBootstrapSecret, sessions, bus });
      }
      await this.app.register(booksRunRoutes, {
        logger,
        runner: this.config.booksRunner ?? null,
        webAppBootstrapSecret,
        sessions,
      });
      await this.app.register(booksBatchRoutes, {
        logger,
        batchStore: new BatchStore(pool),
        booksToken: new BooksToken(this.config.secretsService),
        webAppBootstrapSecret,
        sessions,
      });
      const expenses = new ExpenseStore(pool, this.config.timezone ?? 'UTC');
      const expenseLists = new ExpenseQboLists(qbo, logger);
      // The scorecard's QuickBooks source reads reports through this same connection (ADR-092).
      if (this.metricStore) {
        const connectors = new Map<SourceKind, MetricConnector>([['quickbooks', new QuickBooksConnector(qbo, expenseLists, logger)]]);
        this.metricStore.useConnectors(connectors);
        this.metricRunner = new MetricRunner({ store: this.metricStore, connectors, logger, timezone: this.config.timezone ?? 'UTC' });
        this.metricRunner.start();
        await this.app.register(ventureMetricRoutes, { logger, metrics: this.metricStore, runner: this.metricRunner, webAppBootstrapSecret, sessions });
      }
      const booksService = booksServiceFromEnv(process.env, logger);
      await this.app.register(expenseReportRoutes, {
        logger,
        expenses,
        payments: new PaymentStore(pool),
        lists: expenseLists,
        sender: new ExpenseSender({
          pool, qbo, reports: expenses, lists: expenseLists, logger,
          serviceAccounts: booksService ? () => booksService.accounts() : undefined,
        }),
        webAppBootstrapSecret,
        sessions,
      });
      await this.app.register(booksGraphRoutes, {
        logger,
        graphStore: new GraphSnapshotStore(pool),
        booksToken: new BooksToken(this.config.secretsService),
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Inbox triage settings form. Values go to the encrypted vault; the token is write-only.
    if (this.config.secretsService && this.config.inboxTriage && webAppBootstrapSecret) {
      await this.app.register(inboxTriageRoutes, {
        logger,
        secrets: this.config.secretsService,
        controller: this.config.inboxTriage,
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Contacts cards on the connections page: the Matrix bridges' addresses and secrets (read-only contact lists) and the
    // Mac mini's import token. Values go to the encrypted vault; secrets are write-only.
    if (this.config.secretsService && webAppBootstrapSecret) {
      await this.app.register(contactsConnectionsRoutes, {
        logger,
        secrets: this.config.secretsService,
        importToken: new ContactsImportToken(this.config.secretsService),
        webAppBootstrapSecret,
        sessions,
      });
      // The Contacts page "Sources" drawer: which mailboxes and bridges the import will read, and each mailbox's
      // Work/Personal category as reported by Command Hub. Read-only; nothing is fetched from Nylas or a bridge.
      const sourcesSecrets = this.config.secretsService;
      await this.app.register(contactsSourcesRoutes, {
        logger,
        secrets: sourcesSecrets,
        categories: new PgMailboxCategoryStore(pool),
        loadMailboxes: () => loadPhoneInboxAccounts(sourcesSecrets),
        webAppBootstrapSecret,
        sessions,
      });
      // The Matrix exporter on the Mac mini: run requests in, per-room message counts out (bearer: the import token).
      await this.app.register(contactsExportRoutes, {
        logger,
        store: new PgExportStore(pool),
        importToken: new ContactsImportToken(sourcesSecrets),
        webAppBootstrapSecret,
        sessions,
      });
      // The mailbox scans: ten years of mail reduced, in the background, to per-person counts (no message content).
      const farmStore = new PgFarmStore(pool);
      const farmScans = new MailboxFarmService(farmStore, logger);
      const farmCategories = new PgMailboxCategoryStore(pool);
      await this.app.register(contactsFarmRoutes, {
        logger,
        service: new FarmFacade(farmStore, farmScans, () => loadPhoneInboxAccounts(sourcesSecrets), farmCategories),
        organizations: async () => {
          const cats: Record<string, MailboxCategory | undefined> = {};
          for (const c of await farmCategories.list()) cats[c.accountId] = c.category;
          return mineOrganizations(await farmStore.allFacts(200_000), cats);
        },
        webAppBootstrapSecret,
        sessions,
      });
      // Preview and Apply for the Sources drawer. Preview is a dry run; Apply does exactly what the preview planned.
      // It reads the Matrix bridges and every scanned mailbox that is connected and has its category.
      await this.app.register(contactsImportRunRoutes, {
        logger,
        getService: async () => {
          const collectors: Collector[] = [];
          for (const bridge of BRIDGES) {
            const keys = bridgeVaultKeys(bridge.id);
            const url = (await sourcesSecrets.get(keys.url))?.trim() ?? '';
            const secret = (await sourcesSecrets.get(keys.secret))?.trim() ?? '';
            if (!url || !secret) continue;
            collectors.push({
              sourceId: `bridge:${bridge.id}`,
              label: bridge.label,
              collect: () => fetchBridgeContacts(bridge, url, secret, logger),
            });
          }
          const mailboxes = await loadPhoneInboxAccounts(sourcesSecrets);
          for (const box of mailboxes) {
            const t = await resolveFarmTarget(box.id, mailboxes, farmCategories);
            if (t.ok && (await farmStore.getRun(box.id))) collectors.push(farmCollector(box.id, `${box.id} mailbox`, t.category, farmStore));
          }
          return new ContactsPullService(
            new ContactImportService(this.config.contactService, new PgImportStore(pool), logger),
            new PgRunStore(pool),
            collectors,
            logger,
          );
        },
        getCleanup: async () => {
          const mailboxes = await loadPhoneInboxAccounts(sourcesSecrets);
          return new ImportCleanupService(
            new PgCleanupStore(pool),
            this.config.contactService,
            async () => {
              const state = { running: false, unfinished: [] as string[] };
              for (const box of mailboxes) {
                const run = await farmStore.getRun(box.id);
                if (run && farmScans.isRunning(box.id)) state.running = true;
                else if (!run || run.status !== 'done') state.unfinished.push(box.id);
              }
              return state;
            },
            logger,
          );
        },
        webAppBootstrapSecret,
        sessions,
      });
    }

    // Console app — registered last so all explicit API/KG routes above take priority
    // over its /* wildcard. The React app handles auth client-side via session cookie.
    await this.app.register(consoleRoutes);

    // Start listening
    await this.app.listen({ port, host: '0.0.0.0' });
    logger.info({ port }, 'HTTP API listening');
  }

  async stop(): Promise<void> {
    await this.metricRunner?.stop();
    await this.app.close();
    this.config.logger.info('HTTP API stopped');
  }
}
