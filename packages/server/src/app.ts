import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { WorkspaceId, type GpuStatus, type Notice, type ProviderId } from "@co/core";
import { createProviders } from "@co/providers";
import { createBenchService } from "./bench.ts";
import { buildBenchRoutes } from "./bench-routes.ts";
import { createChatService } from "./chat.ts";
import type { ServerConfig } from "./config.ts";
import { buildContainerRoutes } from "./container-routes.ts";
import { createContainerService, type DockerProgram } from "./containers.ts";
import { buildDelegationRoutes } from "./delegation-routes.ts";
import { buildDocumentRoutes } from "./document-routes.ts";
import { createOcrService } from "./ocr.ts";
import { createWritingBench } from "./writing-bench.ts";
import { buildWritingRoutes } from "./writing-routes.ts";
import { createDelegationService } from "./delegation.ts";
import { buildDownloadRoutes } from "./download-routes.ts";
import { createDownloadsService } from "./downloads.ts";
import { detachedSpawner, findLaunchers, netstatProbe, type LaunchSpec, type ListenProbe, type Spawner } from "./engine-host.ts";
import { createEnginesService, type EnginesService } from "./engines.ts";
import { createGmailService, type GmailEndpoints } from "./gmail.ts";
import { buildGmailRoutes } from "./gmail-routes.ts";
import { defaultSecretStore, type SecretStore } from "./secret-store.ts";
import { createWebClient, type WebEndpoints } from "./web-search.ts";
import { createWebSettings } from "./web-settings.ts";
import { buildWebRoutes } from "./web-routes.ts";
import { createGpuProbe } from "./gpu.ts";
import { createRequestHandler } from "./http.ts";
import { createIntelRadarService, type IntelFeedEndpoints } from "./intel-radar.ts";
import { buildIntelRoutes } from "./intel-routes.ts";
import type { Logger } from "./log.ts";
import { createProfileRegistry, profileProviders } from "./profiles.ts";
import { createRegulator } from "./regulator.ts";
import { createGoldenService } from "./golden.ts";
import { buildGoldenRoutes } from "./golden-routes.ts";
import { createHorologist } from "./horologist.ts";
import { parallelSlotsFor } from "./parallel-benches.ts";
import { protectAppDataDir } from "./path-guard.ts";
import { createRagService } from "./rag.ts";
import { buildRoutes } from "./routes.ts";
import { EngineScheduler } from "./scheduler.ts";
import { openStore, type Store } from "./store.ts";
import { openTaskStore } from "./task-store.ts";
import { openScheduleStore } from "./schedule-store.ts";
import { buildScheduleRoutes } from "./schedule-routes.ts";
import { createScheduleService, type ScheduleService } from "./schedules.ts";
import { createResearchService } from "./research.ts";
import { buildResearchRoutes } from "./research-routes.ts";
import { createEditsService } from "./edits.ts";
import { buildLessonRoutes } from "./lesson-routes.ts";
import { createLessonService } from "./lessons.ts";
import { buildQuizRoutes } from "./quiz-routes.ts";
import { createQuizService } from "./quiz.ts";
import { buildSkillRoutes } from "./skill-routes.ts";
import { createSkillService } from "./skills.ts";
import { createNotices } from "./notices.ts";
import { buildReviewRoutes } from "./review-routes.ts";
import { createTriageService } from "./triage.ts";
import { buildTriageRoutes } from "./triage-routes.ts";
import { buildEditsRoutes } from "./edits-routes.ts";
import { createTracer, type Tracer } from "./telemetry.ts";

export interface App {
  readonly server: Server;
  readonly url: string;
  readonly engines: EnginesService;
  readonly store: Store;
  /** OTLP trace exporter (a no-op unless CO_OTLP_ENDPOINT is set). */
  readonly telemetry: Tracer;
  /** Starts scheduled tasks; tests call tick() with a fixed clock. */
  readonly schedules: ScheduleService;
  close(): Promise<void>;
}

export const VERSION = "0.2.0";

/** Composition root: config -> storage/adapters -> domain -> HTTP. */
/** Host-machine seams. Production uses the real probes; tests inject deterministic ones. */
export interface HostDeps {
  readonly gpu?: (signal: AbortSignal) => Promise<GpuStatus | null>;
  readonly listenProbe?: ListenProbe;
  readonly launchers?: Partial<Record<ProviderId, LaunchSpec>>;
  readonly spawner?: Spawner;
  readonly intelEndpoints?: Partial<IntelFeedEndpoints>;
  /** Google OAuth and Gmail API origins; tests point them at a fake server. */
  readonly gmailEndpoints?: Partial<GmailEndpoints>;
  /** Encrypts saved connector sign-ins (DPAPI on Windows); tests inject a fake so they never call the OS keystore. */
  readonly secretStore?: SecretStore;
  /** Search API origins; tests point them at a fake server. */
  readonly webEndpoints?: Partial<WebEndpoints>;
  /** Tests only: lets web tools reach fake servers on 127.0.0.1 (private ranges stay blocked). */
  readonly webAllowLoopback?: boolean;
  /** Folder for the one-click "Clockwork notes" workspace; tests use a temp folder. */
  readonly notesDir?: string;
  /** Tests only: the clock scheduled tasks read, and no background timer (tests call schedules.tick()). */
  readonly scheduleClock?: () => Date;
  /** How Docker is started. Tests use a stand-in, so they never reach the real one. */
  readonly docker?: DockerProgram;
  /** Shows a desktop notification. Absent when no desktop shell runs this server. */
  readonly onNotice?: (notice: Notice) => void;
}

export async function startApp(config: ServerConfig, log: Logger, env: Readonly<Record<string, string | undefined>>, host: HostDeps = {}): Promise<App> {
  if (config.dataDir !== ":memory:") protectAppDataDir(config.dataDir);
  const store = openStore(config.dataDir === ":memory:" ? ":memory:" : path.join(config.dataDir, "clockwork.db"));
  const recovered = store.recoverInterrupted();
  if (recovered > 0) log.warn("interrupted_messages_recovered", { count: recovered });

  const tasks = openTaskStore(store.database);
  const interruptedTasks = tasks.recoverInterrupted();
  if (interruptedTasks > 0) log.warn("interrupted_tasks_recovered", { count: interruptedTasks });

  const scheduler = new EngineScheduler(1);
  const telemetry = createTracer({ config: config.telemetry, log: log.child({ domain: "telemetry" }), serviceVersion: VERSION });
  if (config.telemetry) log.info("otlp_export_enabled", { endpoint: new URL(config.telemetry.tracesUrl).origin, contentCapture: config.telemetry.contentCapture });
  const profiles = createProfileRegistry(store.database);
  const regulator = createRegulator(store.database);
  // The profile wrapper needs each model's engine-reported family, which the engines service learns on scan.
  let enginesRef: EnginesService | undefined;
  const gpu = host.gpu ?? createGpuProbe();
  const engines = createEnginesService({
    launchers: host.launchers ?? findLaunchers(env),
    spawner: host.spawner ?? detachedSpawner,
    listenProbe: host.listenProbe ?? netstatProbe,
    env: { ...env },
    providers: profileProviders(createProviders(env), profiles, (p, m) => enginesRef?.modelInfo(p, m)?.family),
    scheduler,
    gpu,
    pendingGates: () => tasks.countPendingApprovals(),
    toReview: () => tasks.countSetAside(),
    log: log.child({ domain: "engines" }),
  });
  enginesRef = engines;
  const ocr = createOcrService({ db: store.database, engines, scheduler, log: log.child({ domain: "ocr" }) });
  const rag = createRagService({
    db: store.database,
    engines,
    scheduler,
    ocr,
    log: log.child({ domain: "rag" }),
  });
  const secrets = host.secretStore ?? defaultSecretStore();
  const webSettings = await createWebSettings({ db: store.database, secrets, log: log.child({ domain: "web" }) });
  const web = createWebClient({
    braveKey: () => webSettings.key("brave"),
    openalexKey: () => webSettings.key("openalex"),
    ...(host.webEndpoints ? { endpoints: host.webEndpoints } : {}),
    ...(host.webAllowLoopback ? { allowLoopback: true } : {}),
  });
  const gmail = await createGmailService({
    dataDir: config.dataDir,
    log: log.child({ domain: "gmail" }),
    ...(host.gmailEndpoints ? { endpoints: host.gmailEndpoints } : {}),
    secrets,
  });
  const lessons = createLessonService(store.database);
  const triage = createTriageService(store.database);
  const skills = createSkillService(store.database);
  const notices = createNotices({ tasks, send: host.onNotice ?? (() => undefined) });
  const containers = createContainerService({
    ...(host.docker ? { docker: host.docker } : {}),
    // Marks this installation's containers, so another copy's are never touched.
    owner: createHash("sha256").update(config.dataDir).digest("hex").slice(0, 16),
    log: log.child({ domain: "containers" }),
  });
  const delegation = createDelegationService({
    web,
    rag,
    lessons,
    triage,
    tasks,
    engines,
    scheduler,
    log: log.child({ domain: "delegation" }),
    onApprovalsChanged: () => engines.notify(),
    onNeedsUser: notices.needsUser,
    onEnded: notices.ended,
    profiles,
    regulator,
    tracer: telemetry,
    parallelSlots: (ref) => parallelSlotsFor(ref, env, engines),
    gmail,
    ocr,
    containers,
  });
  const scheduleStore = openScheduleStore(store.database, host.scheduleClock);
  const schedules = createScheduleService({
    schedules: scheduleStore,
    tasks,
    delegation,
    log: log.child({ domain: "schedules" }),
    ...(host.scheduleClock ? { now: host.scheduleClock, timer: false } : {}),
  });
  const chat = createChatService({
    gmail,
    store,
    engines,
    scheduler,
    rag,
    profiles,
    log: log.child({ domain: "chat" }),
    tracer: telemetry,
    calibrateClaim: regulator.calibrateClaim,
    lessons,
    skills,
    // Fail closed: an id that does not parse or no longer exists is treated as sensitive.
    isSensitiveWorkspace: (id) => {
      const parsed = WorkspaceId.safeParse(id);
      return parsed.success ? (tasks.getWorkspace(parsed.data)?.sensitive ?? true) : true;
    },
  });
  const downloads = createDownloadsService({ engines, gpu, env, log: log.child({ domain: "downloads" }) });
  const bench = createBenchService({ engines, scheduler, chat, store, log: log.child({ domain: "bench" }) });
  const intel = createIntelRadarService({
    db: store.database,
    engines,
    log: log.child({ domain: "intel" }),
    ...(host.intelEndpoints ? { endpoints: host.intelEndpoints } : {}),
  });
  const golden = createGoldenService({ db: store.database, engines, scheduler, profiles, regulator, log: log.child({ domain: "golden" }) });
  const horologist = createHorologist({ golden, engines, scheduler, profiles, log: log.child({ domain: "horologist" }) });
  const research = createResearchService({ engines, scheduler, rag, web, tasks, calibrateClaim: regulator.calibrateClaim, log: log.child({ domain: "research" }) });
  const writing = createWritingBench({ db: store.database, engines, scheduler, chat, store, skills, log: log.child({ domain: "writing" }) });
  const routes = [
    ...buildRoutes({ store, engines, chat, regulator, config, version: VERSION }),
    ...buildDelegationRoutes({ tasks, delegation, engines, rag, notesDir: host.notesDir ?? path.join(os.homedir(), "Documents", "Clockwork notes") }),
    ...buildDownloadRoutes(downloads),
    ...buildBenchRoutes(bench),
    ...buildGoldenRoutes({ golden, horologist, profiles, regulator, tasks }),
    ...buildIntelRoutes(intel),
    ...buildGmailRoutes(gmail, triage),
    ...buildTriageRoutes(triage),
    ...buildDocumentRoutes(ocr),
    ...buildWritingRoutes(writing),
    ...buildWebRoutes(webSettings, web),
    ...buildScheduleRoutes({ schedules: scheduleStore, service: schedules, tasks, engines }),
    ...buildReviewRoutes({ tasks, schedules: scheduleStore, db: store.database, now: host.scheduleClock ?? (() => new Date()) }),
    ...buildResearchRoutes({ research, tasks }),
    ...buildEditsRoutes(createEditsService({ engines, scheduler, lessons, log: log.child({ domain: "edits" }) })),
    ...buildLessonRoutes(lessons),
    ...buildContainerRoutes(containers),
    ...buildSkillRoutes(skills),
    ...buildQuizRoutes(createQuizService({ db: store.database, store, engines, scheduler, log: log.child({ domain: "quiz" }), ...(host.scheduleClock ? { now: host.scheduleClock } : {}) })),
  ];

  let boundPort = config.port;
  const server = createServer(createRequestHandler({ routes, config, log, boundPort: () => boundPort }));
  server.requestTimeout = 0; // streaming replies can run for minutes; per-reply caps live in the chat service
  server.headersTimeout = 30_000;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => resolve());
  });
  boundPort = (server.address() as AddressInfo).port;
  const hostForUrl = config.host.includes(":") ? `[${config.host}]` : config.host;
  const url = `http://${hostForUrl}:${boundPort}`;
  void engines.rescan(AbortSignal.timeout(5_000)).catch((err: unknown) => log.warn("initial_scan_failed", { err }));

  return {
    server,
    url,
    engines,
    store,
    telemetry,
    schedules,
    async close() {
      schedules.dispose();
      // Both start stopping at once: a run can be waiting for its container, and both need the database until they end.
      await Promise.all([delegation.dispose(), containers.dispose()]);
      gmail.dispose();
      downloads.dispose();
      engines.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
      await telemetry.shutdown();
    },
  };
}
