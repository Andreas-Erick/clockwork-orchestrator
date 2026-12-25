import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  Certificate,
  ChatAttachment,
  CognitiveEffort,
  Conversation,
  ConversationId,
  Download,
  EngineStatus,
  MessageId,
  ProviderId,
  ProviderStatus,
  ReviewRun,
  Skill,
  TaskSummary,
  Workspace,
} from "@co/core";
import { estimateLoadMs, gmailConnected as anyMailboxConnected, isChatModel, isTerminalTask, parseParameterBillions, pickFastModel, pickMainModel } from "@co/core";
import { ApiError, api, subscribeDownloads, subscribeEngineStatus } from "../api/client.ts";
import { desktop } from "../desktop-bridge.ts";
import { formatBytes, formatSeconds, modKey } from "../lib/format.ts";
import { whileVisible } from "../lib/while-visible.ts";
import { buildTaskRoles } from "../lib/gear-train.ts";
import { pullTarget, quickStartModel, recommendModel, setupStage, stoppedDownload, type CatalogRec } from "../lib/onboarding.ts";
import { folderSearch } from "../lib/readiness.ts";
import { startsNewChat } from "../lib/summon.ts";
import { taskLine, waitingTasks } from "../lib/task-list.ts";
import { certificateView, modelKey } from "../lib/bench-view.ts";
import { LayoutMode, THEME_LABELS, ThemeId, usePrefs, type AtelierFrameMode } from "../state/prefs.ts";
import { useTaskView } from "../state/useTaskView.ts";
import { useThread } from "../state/useThread.ts";
import { CommandDeck, type Command } from "./CommandDeck.tsx";
import { EnginesSheet } from "./EnginesSheet.tsx";
import { GearTrainPicker } from "./GearTrainPicker.tsx";
import { Escapement } from "./Escapement.tsx";
import { HistoryDrawer } from "./HistoryDrawer.tsx";
import { Home } from "./Home.tsx";
import { IntelRadarSheet } from "./IntelRadarSheet.tsx";
import { IntelligenceLabSheet } from "./IntelligenceLabSheet.tsx";
import { ScheduleSheet } from "./ScheduleSheet.tsx";
import { OutcomesSheet } from "./OutcomesSheet.tsx";
import { ReviewSheet } from "./ReviewSheet.tsx";
import { ResearchSheet } from "./ResearchSheet.tsx";
import { EditorSheet } from "./EditorSheet.tsx";
import { RegulatorBenchSheet } from "./RegulatorBenchSheet.tsx";
import { QuizSheet } from "./QuizSheet.tsx";
import { SkillsSheet } from "./SkillsSheet.tsx";
import { picksForNewChat, skillInChat, type SkillPicks } from "../lib/skill-view.ts";
import { WritingBenchSheet } from "./WritingBenchSheet.tsx";
import { RunLedger } from "./RunLedger.tsx";
import { TasksSheet } from "./TasksSheet.tsx";
import { Thread } from "./Thread.tsx";
import { WorkspacesSheet } from "./WorkspacesSheet.tsx";
import { ConnectionsSheet, type ConnectionFocus } from "./ConnectionsSheet.tsx";
import { INBOX_TASK } from "./Home.tsx";
import { SUGGESTED_VISION_MODEL } from "../lib/attach-note.ts";

const AtelierFloor = lazy(() => import("./AtelierFloor.tsx"));
const LAYOUT_CYCLE: readonly LayoutMode[] = ["desk", "split", "atelier"];

type Overlay =
  | { kind: "none" }
  | { kind: "deck"; query: string; scope?: { group: string; label: string; empty?: { message: string; actionLabel: string; run: () => void } } }
  | { kind: "history" }
  | { kind: "engines" }
  | { kind: "workspaces"; section?: "task-models" }
  | { kind: "tasks" }
  | { kind: "review" }
  | { kind: "outcomes" }
  | { kind: "lab" }
  | { kind: "bench" }
  | { kind: "writing" }
  | { kind: "connections"; focus: ConnectionFocus }
  | { kind: "intel" }
  | { kind: "schedules"; goal: string }
  | { kind: "research"; question: string }
  | { kind: "editor"; text?: string }
  | { kind: "skills" }
  | { kind: "quiz" };

interface Toast {
  readonly id: number;
  readonly message: string;
  readonly action?: { label: string; run: () => void };
}

const UNDO_MS = 8_000;
/** Scheduled tasks start on their own, so the list is read again even when nothing is clicked. */
const RUNS_POLL_MS = 30_000;
const EFFORT_CYCLE: readonly CognitiveEffort[] = ["auto", "instant", "balanced", "deep"];

function readRunFromUrl(): string | null {
  const id = new URLSearchParams(window.location.search).get("run");
  return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

function readConversationFromUrl(): ConversationId | null {
  const id = new URLSearchParams(window.location.search).get("c");
  return id && /^[0-9a-f-]{36}$/i.test(id) ? (id as ConversationId) : null;
}

export function Desk() {
  const [prefs, setPrefs] = usePrefs();
  const [overlay, setOverlay] = useState<Overlay>({ kind: "none" });
  const [engines, setEngines] = useState<ProviderStatus[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [starting, setStarting] = useState<ProviderId | null>(null);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [connected, setConnected] = useState(true);
  const [conversations, setConversations] = useState<Conversation[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<ConversationId | null>(readConversationFromUrl);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const pendingDeletes = useRef(new Map<string, number>());
  const [mode, setMode] = useState<"chat" | "delegate">("chat");
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [gmailConnected, setGmailConnected] = useState(false);
  /** Text to put in the composer from outside the Home screen (e.g. "Try it: sort my unread mail"). */
  const [composerSeed, setComposerSeed] = useState<{ text: string; nonce: number; attachment?: ChatAttachment; returned?: true } | null>(null);
  const [runs, setRuns] = useState<TaskSummary[]>([]);
  const [review, setReview] = useState<ReviewRun[] | null>(null);
  /** The message a chat search led to. */
  const [jumpTo, setJumpTo] = useState<{ id: MessageId; nonce: number } | null>(null);
  const [downloads, setDownloads] = useState<Download[]>([]);
  const finishedDownloads = useRef(new Set<string>());
  const [activeRunId, setActiveRunId] = useState<string | null>(readRunFromUrl);

  // ---------- data ----------
  const loadConversations = useCallback(async () => {
    try {
      setConversations((await api.conversations()).conversations);
      setHistoryError(null);
    } catch (err) {
      setHistoryError(err instanceof ApiError ? err.message : "Couldn't load your chats.");
    }
  }, []);

  const rescan = useCallback(async (refresh: boolean) => {
    setScanning(true);
    try {
      setEngines((await api.engines(refresh)).engines);
      setScanError(null);
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : "Couldn't check the engines.");
    } finally {
      setScanning(false);
    }
  }, []);

  const loadWorkspaces = useCallback(async () => {
    try {
      setWorkspaces((await api.workspaces()).workspaces);
    } catch {
      // surfaced when the user opens the workspaces dialog
    }
  }, []);
  const [certificates, setCertificates] = useState<ReadonlyMap<string, Certificate>>(new Map());
  const loadCertificates = useCallback(async () => {
    try {
      const { certificates: list } = await api.certificates();
      setCertificates(new Map(list.map((c) => [modelKey(c), c])));
    } catch {
      // badges are a hint in the model picker; the Regulator Bench shows the error
    }
  }, []);
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const loadSkills = useCallback(async () => {
    try {
      setSkills((await api.skills()).skills);
    } catch {
      // opening Skills tries again
    }
  }, []);
  const lastRuns = useRef<readonly TaskSummary[]>([]);
  const loadRuns = useCallback(async (): Promise<readonly TaskSummary[]> => {
    try {
      const { tasks } = await api.tasks();
      lastRuns.current = tasks;
      setRuns(tasks);
      return tasks;
    } catch {
      return lastRuns.current; // the next poll tries again
    }
  }, []);

  const loadReview = useCallback(async () => {
    try {
      setReview((await api.review()).runs);
    } catch {
      // the next change in the count, or opening the review, tries again
    }
  }, []);

  const startEngine = useCallback(async (id: ProviderId) => {
    setStarting(id);
    setScanError(null);
    try {
      setEngines((await api.startEngine(id)).engines);
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : "Couldn't start that engine.");
    } finally {
      setStarting(null);
    }
  }, []);

  useEffect(() => {
    void rescan(false);
    void loadConversations();
    void loadWorkspaces();
    void loadRuns();
    void loadCertificates();
    void loadSkills();
    const subscribe = () => subscribeDownloads((list) => {
      setDownloads(list);
      for (const d of list) {
        if (d.status === "done" && !finishedDownloads.current.has(d.id)) {
          finishedDownloads.current.add(d.id);
          void rescan(false);
          if (document.hidden) desktop?.notify("Model downloaded", `${d.model} is ready to use.`);
          // Also confirm inside the app: with the window open, the model otherwise just appears silently.
          setToast({ id: Date.now(), message: `${d.model} is downloaded and ready. Say hi!` });
        }
      }
    });
    // The desktop app reports a finished download while its window is hidden; a hidden browser tab can't, and gives the connection back.
    const stopDownloads = desktop ? subscribe() : whileVisible(subscribe);
    // Each status tick spawns nvidia-smi on the server (every 2 s). Unsubscribe while the window is hidden or
    // minimized; with no listeners the server stops polling. Re-showing resubscribes, and the server sends a fresh status.
    let stopStatus: (() => void) | null = null;
    const syncStatusStream = () => {
      if (document.hidden) {
        stopStatus?.();
        stopStatus = null;
      } else if (!stopStatus) {
        stopStatus = subscribeEngineStatus(setStatus, setConnected);
      }
    };
    syncStatusStream();
    document.addEventListener("visibilitychange", syncStatusStream);
    return () => {
      document.removeEventListener("visibilitychange", syncStatusStream);
      stopDownloads();
      stopStatus?.();
    };
  }, [rescan, loadConversations, loadWorkspaces, loadRuns, loadCertificates, loadSkills]);

  useEffect(() => {
    const id = window.setInterval(() => void loadRuns(), RUNS_POLL_MS);
    return () => window.clearInterval(id);
  }, [loadRuns]);
  // The live status counts what waits for the user, so a change there means the list is out of date.
  const waitingCount = status?.pendingGates ?? 0;
  const reviewCount = status?.toReview ?? 0;
  useEffect(() => void loadRuns(), [waitingCount, reviewCount, loadRuns]);
  useEffect(() => void loadReview(), [reviewCount, loadReview]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (conversationId) url.searchParams.set("c", conversationId);
    else url.searchParams.delete("c");
    if (activeRunId) url.searchParams.set("run", activeRunId);
    else url.searchParams.delete("run");
    window.history.replaceState(null, "", url);
  }, [conversationId, activeRunId]);

  useEffect(() => {
    if (prefs.theme === "graphite") delete document.documentElement.dataset["theme"];
    else document.documentElement.dataset["theme"] = prefs.theme;
    desktop?.setTheme(prefs.theme);
  }, [prefs.theme]);

  useEffect(() => {
    const flush = () => {
      for (const [id, timer] of pendingDeletes.current) {
        window.clearTimeout(timer);
        void api.deleteConversation(id as ConversationId).catch(() => undefined);
      }
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, []);

  // ---------- model selection ----------
  const available = useMemo(
    () =>
      (engines ?? [])
        .filter((e) => e.reachable)
        .flatMap((e) => e.models.filter((m) => !m.isEmbeddingOnly && isChatModel(m.id, m.capabilities)).map((m) => ({ provider: e.id, model: m.id, sizeBytes: m.sizeBytes, remote: m.remote, info: m }))),
    [engines],
  );
  const installedRefs = useMemo(() => available.filter((a) => !a.remote).map((a) => ({ provider: a.provider, model: a.model })), [available]);
  const gpuTotalMb = status?.gpu?.totalMb ?? null;
  const mainModel = useMemo(() => pickMainModel(available, gpuTotalMb), [available, gpuTotalMb]);
  const fastModel = useMemo(() => pickFastModel(available), [available]);
  const selection = useMemo(() => {
    const fromPrefs = available.find((a) => a.provider === prefs.provider && a.model === prefs.model);
    if (fromPrefs) return fromPrefs;
    return mainModel;
  }, [available, prefs.provider, prefs.model, mainModel]);

  /** Offered when a document is attached to a chat with a model under 10B. */
  const largerModel = useMemo(() => {
    const size = selection ? parseParameterBillions(selection.model, selection.info.parameterSize) : null;
    return selection && mainModel && size !== null && size < 10 && mainModel.model !== selection.model && (mainModel.sizeBytes ?? 0) > (selection.sizeBytes ?? 0) ? mainModel : null;
  }, [selection, mainModel]);

  const selectModel = useCallback((provider: ProviderId, model: string) => setPrefs({ provider, model }), [setPrefs]);

  // A model that runs on Ollama's servers is never picked for the user, so on its own it doesn't finish the setup.
  const stage = setupStage(engines, selection ? available.length : 0, downloads);
  const activeDownload = downloads.find((d) => d.finishedAt === null) ?? null;
  const blockedReason =
    stage === "no_engine"
      ? "Almost ready: the free AI engine (Ollama) isn't running yet. You can type now; your message sends once setup is done."
      : stage === "no_model"
        ? "Almost ready: download an AI model to start chatting (one time)."
        : stage === "downloading"
          ? `Downloading ${activeDownload?.model ?? "your model"}… you can type now; your message sends when it's ready.`
          : null;

  // ---------- first run ----------
  const [catalog, setCatalog] = useState<CatalogRec[]>([]);
  const [setupError, setSetupError] = useState<string | null>(null);
  useEffect(() => {
    if (stage === "ready" || stage === "checking") return;
    void api
      .catalog()
      .then((res) => setCatalog(res.items))
      .catch(() => undefined);
  }, [stage, status?.gpu?.totalMb]);
  const recommended = useMemo(() => recommendModel(catalog, (status?.gpu ?? null) !== null), [catalog, status?.gpu]);
  // While no engine answers, look again every 5 s so installing Ollama "just works" without a Rescan click.
  useEffect(() => {
    if (stage !== "no_engine") return;
    const id = window.setInterval(() => {
      // A real look: without it the server answers with its last scan, in which nothing was running.
      if (!document.hidden) void rescan(true);
    }, 5_000);
    return () => window.clearInterval(id);
  }, [stage, rescan]);
  const quickStart = useMemo(() => quickStartModel(catalog, recommended), [catalog, recommended]);
  const downloadModel = useCallback(async (id: string) => {
    const target = pullTarget(engines);
    if (!target) return;
    setSetupError(null);
    try {
      await api.startDownload(target.id, id);
    } catch (err) {
      setSetupError(err instanceof ApiError ? err.message : "Couldn't start the download. Check your internet connection and try again.");
    }
  }, [engines]);

  // ---------- thread ----------
  const [skillPicks, setSkillPicks] = useState<SkillPicks>(new Map());
  const onConversationCreated = useCallback((c: Conversation) => {
    setConversationId(c.id);
    setSkillPicks((picks) => picksForNewChat(picks, c.id));
    setConversations((list) => [c, ...(list ?? [])]);
  }, []);
  const { state: thread, send, stop, reload, dismissError, removeDocument } = useThread(conversationId, onConversationCreated, loadConversations);

  const skill = skillInChat(skills ?? [], skillPicks, conversationId, thread.conversation?.id === conversationId ? thread.messages : []);
  const skillId = skill?.id ?? null;
  const chooseSkill = useCallback((id: string | null) => setSkillPicks((picks) => new Map(picks).set(conversationId, id)), [conversationId]);
  const openSkills = useCallback(() => {
    void loadSkills();
    setOverlay({ kind: "skills" });
  }, [loadSkills]);

  const workspaceId = workspaces.some((w) => w.id === prefs.workspaceId) ? prefs.workspaceId : (workspaces[0]?.id ?? null);
  const activeWorkspace = useMemo(() => workspaces.find((w) => w.id === workspaceId) ?? null, [workspaces, workspaceId]);

  const observedTaskId = useMemo(() => {
    if (activeRunId) return activeRunId;
    if (prefs.layout === "desk") return null;
    const liveRun = runs.find((r) => !isTerminalTask(r.state));
    return liveRun?.id ?? runs[0]?.id ?? null;
  }, [activeRunId, prefs.layout, runs]);

  const { view: sharedTaskView, connected: sharedTaskConnected, setView: setSharedTaskView } = useTaskView(observedTaskId);

  // A first message typed during setup waits here and sends itself once a model is ready.
  const [queued, setQueued] = useState<{ content: string; conversationId: ConversationId | null; attachment?: ChatAttachment } | null>(null);
  const onSend = useCallback(
    async (content: string, attachment?: ChatAttachment) => {
      if (!selection) {
        if (stage === "ready" || stage === "checking") {
          setToast({ id: Date.now(), message: stage === "checking" ? "Still looking for your AI models. Try again in a moment." : "Choose a model first." });
          return false;
        }
        if (queued) {
          setToast({ id: Date.now(), message: "One message is already waiting to send. Press Edit to change it." });
          return false;
        }
        setQueued({ content, conversationId, ...(attachment ? { attachment } : {}) });
        return true;
      }
      const ok = await send(content, {
        provider: selection.provider,
        model: selection.model,
        effort: prefs.effort,
        verifyCode: prefs.verifyCode,
        ...(prefs.writingMode === "academic_ieee" ? { writingMode: "academic_ieee" as const } : {}),
        ...(prefs.groundInWorkspace && workspaceId ? { workspaceId } : {}),
        ...(skillId ? { skillId } : {}),
        ...(attachment ? { attachment } : {}),
      });
      if (document.hidden) desktop?.notify("Reply ready", content.slice(0, 80));
      return ok;
    },
    [selection, send, prefs.effort, prefs.verifyCode, prefs.writingMode, prefs.groundInWorkspace, workspaceId, skillId, stage, queued, conversationId],
  );
  const returnToBox = useCallback(
    (m: { content: string; attachment?: ChatAttachment }) => setComposerSeed({ text: m.content, nonce: Date.now(), returned: true, ...(m.attachment ? { attachment: m.attachment } : {}) }),
    [],
  );
  const chatLoaded = conversationId === null || (thread.load.status === "ready" && thread.conversation?.id === conversationId);
  useEffect(() => {
    // Only into the chat it was written in, and once that chat's messages are there.
    if (queued === null || !selection || queued.conversationId !== conversationId || !chatLoaded) return;
    setQueued(null);
    void onSend(queued.content, queued.attachment).then((ok) => {
      if (!ok) returnToBox(queued);
    });
  }, [queued, selection, onSend, conversationId, chatLoaded, returnToBox]);
  const editQueued = useCallback(() => {
    if (!queued) return;
    setQueued(null);
    returnToBox(queued);
  }, [queued, returnToBox]);

  const onDelegate = useCallback(
    async (goal: string) => {
      if (!selection || !workspaceId) return false;
      try {
        const planner = { provider: selection.provider, model: selection.model };
        const roles = buildTaskRoles(planner, { worker: prefs.workerModel, escalation: prefs.escalationModel }, installedRefs);
        const { task } = await api.createTask({ goal, workspaceId, ...planner, ...(roles ? { roles } : {}), ...(prefs.webResearch ? { webResearch: true } : {}) });
        setActiveRunId(task.id);
        void loadRuns();
        return true;
      } catch (err) {
        setToast({ id: Date.now(), message: err instanceof ApiError ? err.message : "Couldn't start the task." });
        return false;
      }
    },
    [selection, workspaceId, loadRuns, prefs.workerModel, prefs.escalationModel, prefs.webResearch, installedRefs],
  );

  /** Stable, so finished turns don't re-render while a reply streams. */
  const onLookUp = useCallback((question: string) => setOverlay({ kind: "research", question }), []);

  /** The full-screen 3D view has no chat pane, so opening a chat or filling the message box brings it back. */
  const showChat = useCallback(() => {
    if (prefs.layout === "atelier") setPrefs({ layout: "desk" });
  }, [prefs.layout, setPrefs]);
  const openConversation = useCallback(
    (id: ConversationId, at?: MessageId) => {
      showChat();
      setJumpTo(at ? { id: at, nonce: Date.now() } : null);
      setConversationId(id);
    },
    [showChat],
  );
  const openRun = useCallback(
    (id: string) => {
      setOverlay({ kind: "none" });
      setActiveRunId(id);
      void loadRuns();
    },
    [loadRuns],
  );

  const openReview = useCallback(() => {
    void loadReview();
    setOverlay({ kind: "review" });
  }, [loadReview]);

  const newConversation = useCallback(() => {
    stop();
    showChat();
    setConversationId(null);
  }, [stop, showChat]);

  // From the desktop shell: a clicked notice opens its run, the global shortcut lands in the message box.
  const summoned = useRef(() => undefined as void);
  summoned.current = () => {
    if (document.querySelector("dialog[open]")) return; // never pull the user out of something they are deciding
    const typed = document.querySelector<HTMLTextAreaElement>("#composer-input")?.value ?? "";
    if (startsNewChat({ updatedAt: thread.conversation?.updatedAt ?? null, typed, replying: thread.draft !== null, now: Date.now() })) newConversation();
    else showChat();
    requestAnimationFrame(() => document.getElementById("composer-input")?.focus());
  };
  useEffect(() => desktop?.onSummon(() => summoned.current()), []);
  useEffect(() => desktop?.onOpenTask(openRun), [openRun]);

  // A finished run on screen counts as seen; schedules whose results are never opened ask whether to go on.
  const seenRunId = activeRunId && sharedTaskView?.task.id === activeRunId && (sharedTaskView.task.state === "done" || sharedTaskView.task.state === "failed") ? activeRunId : null;
  useEffect(() => {
    if (seenRunId) void api.markTaskOpened(seenRunId).catch(() => undefined);
  }, [seenRunId]);

  const deleteConversation = useCallback(
    (c: Conversation) => {
      setHidden((h) => new Set(h).add(c.id));
      if (c.id === conversationId) setConversationId(null);
      const timer = window.setTimeout(() => {
        pendingDeletes.current.delete(c.id);
        void api
          .deleteConversation(c.id)
          .then(loadConversations)
          .catch(() => {
            setHidden((h) => {
              const next = new Set(h);
              next.delete(c.id);
              return next;
            });
            setToast({ id: Date.now(), message: "Couldn't delete that chat. It's back in the list." });
          });
      }, UNDO_MS);
      pendingDeletes.current.set(c.id, timer);
      setToast({
        id: Date.now(),
        message: `Deleted “${c.title.length > 40 ? `${c.title.slice(0, 40)}…` : c.title}”`,
        action: {
          label: "Undo",
          run: () => {
            window.clearTimeout(timer);
            pendingDeletes.current.delete(c.id);
            setHidden((h) => {
              const next = new Set(h);
              next.delete(c.id);
              return next;
            });
            setToast(null);
          },
        },
      });
    },
    [conversationId, loadConversations],
  );

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast((t) => (t?.id === toast.id ? null : t)), UNDO_MS);
    return () => window.clearTimeout(id);
  }, [toast]);

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOverlay((o) => (o.kind === "deck" ? { kind: "none" } : { kind: "deck", query: "" }));
      } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setOverlay((o) => (o.kind === "history" ? { kind: "none" } : { kind: "history" }));
      } else if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setMode((m) => (m === "chat" ? "delegate" : "chat"));
      } else if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        setOverlay((o) => (o.kind === "lab" ? { kind: "none" } : { kind: "lab" }));
      } else if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        setOverlay((o) => (o.kind === "intel" ? { kind: "none" } : { kind: "intel" }));
      } else if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "g") {
        e.preventDefault();
        setOverlay((o) => (o.kind === "bench" ? { kind: "none" } : { kind: "bench" }));
      } else if (mod && e.shiftKey && !e.altKey && (e.code === "Digit3" || e.key === "3" || e.key === "#")) {
        e.preventDefault();
        const nextLayout = LAYOUT_CYCLE[(LAYOUT_CYCLE.indexOf(prefs.layout) + 1) % LAYOUT_CYCLE.length] ?? "split";
        setPrefs({ layout: nextLayout });
      } else if (mod && !e.shiftKey && e.key === "\\") {
        e.preventDefault();
        setActiveRunId((id) => (id ? null : (runs[0]?.id ?? null)));
      } else if (e.key === "Escape" && overlay.kind === "none" && thread.draft) {
        e.preventDefault();
        stop();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay.kind, thread.draft, stop, runs, prefs.layout, setPrefs]);

  const close = useCallback(() => setOverlay({ kind: "none" }), []);

  // Gmail's state decides starters and placeholders; re-read it whenever a sheet closes (it may have been connected there).
  useEffect(() => {
    if (overlay.kind !== "none") return;
    void api
      .gmailStatus()
      .then((g) => setGmailConnected(anyMailboxConnected(g)))
      .catch(() => undefined);
  }, [overlay.kind]);

  const tryInbox = useCallback(() => {
    setOverlay({ kind: "none" });
    showChat();
    setMode("delegate");
    setComposerSeed({ text: INBOX_TASK, nonce: Date.now() });
  }, [showChat]);

  const [preparingId, setPreparingId] = useState<string | null>(null);
  /** Makes a folder searchable for chat and reports, from wherever the user noticed it wasn't. */
  const prepareFolder = useCallback(
    async (id: string) => {
      if (preparingId) return;
      setPreparingId(id);
      try {
        const res = await api.indexWorkspace(id);
        await loadWorkspaces();
        setToast({
          id: Date.now(),
          message: res.chunksIndexed > 0 ? `Ready: answers can now use ${res.filesIndexed} file${res.filesIndexed === 1 ? "" : "s"} from this folder.${res.moreFiles ? " It has more files than can be read; add a subfolder on its own to search the rest." : ""}` : "No readable text was found in this folder.",
        });
      } catch (err) {
        setToast({ id: Date.now(), message: err instanceof ApiError ? err.message : "Couldn't prepare this folder for search." });
      } finally {
        setPreparingId(null);
      }
    },
    [preparingId, loadWorkspaces],
  );

  const useNotesFolder = useCallback(async () => {
    try {
      const { workspace } = await api.createNotesFolder();
      await loadWorkspaces();
      setPrefs({ workspaceId: workspace.id });
      setToast({ id: Date.now(), message: `Using your "Clockwork notes" folder: ${workspace.path}` });
    } catch (err) {
      setToast({ id: Date.now(), message: err instanceof ApiError ? err.message : "Couldn't make the notes folder." });
    }
  }, [loadWorkspaces, setPrefs]);

  const getImageModel = useCallback(async () => {
    const target = pullTarget(engines);
    if (!target) {
      setToast({ id: Date.now(), message: "Start Ollama first (Menu, then AI models), then try again." });
      return;
    }
    try {
      await api.startDownload(target.id, SUGGESTED_VISION_MODEL.tag);
      setToast({ id: Date.now(), message: `Downloading ${SUGGESTED_VISION_MODEL.label} (${SUGGESTED_VISION_MODEL.size}). Attach the PDF again when it's done.` });
    } catch (err) {
      setToast({ id: Date.now(), message: err instanceof ApiError ? err.message : "Couldn't start the download." });
    }
  }, [engines]);
  /** Models & engines, scrolled to the model list (not the advanced "download by name" field). */
  const openCatalog = useCallback(() => {
    setOverlay({ kind: "engines" });
    requestAnimationFrame(() => {
      const list = document.getElementById("model-catalog");
      if (list instanceof HTMLDetailsElement) list.open = true;
      list?.scrollIntoView({ block: "start" });
    });
  }, []);
  const chooseModel = useCallback(
    () =>
      setOverlay({
        kind: "deck",
        query: "",
        scope: {
          group: "Models",
          label: "Choose a model",
          empty: { message: "No AI models installed yet.", actionLabel: "Get a model", run: openCatalog },
        },
      }),
    [openCatalog],
  );
  /** For screens that need a model: choose one of the installed, or get the first. */
  const getModel = available.length > 0 ? chooseModel : openCatalog;
  const openTasks = useCallback(() => {
    void loadRuns();
    setOverlay({ kind: "tasks" });
  }, [loadRuns]);

  // ---------- command registry ----------
  const commands = useMemo<Command[]>(() => {
    const nextEffort = EFFORT_CYCLE[(EFFORT_CYCLE.indexOf(prefs.effort) + 1) % EFFORT_CYCLE.length] ?? "auto";
    const list: Command[] = [
      { id: "new", group: "Actions", title: "New chat", run: newConversation },
      {
        id: "atelier-split",
        group: "Actions",
        title: "View: chat + 3D office",
        meta: `${modKey}+Shift+3`,
        keywords: "3d office floor agents split spatial studio",
        run: () => setPrefs({ layout: "split" }),
      },
      {
        id: "atelier-full",
        group: "Actions",
        title: "View: 3D office, full screen",
        keywords: "3d office floor agents fullscreen spatial studio",
        run: () => setPrefs({ layout: "atelier" }),
      },
      ...(prefs.layout !== "desk"
        ? [
            {
              id: "atelier-desk",
              group: "Actions",
              title: "View: chat only",
              keywords: "2d classic desk close 3d",
              run: () => setPrefs({ layout: "desk" }),
            },
          ]
        : []),
      {
        id: "intel-radar",
        group: "Actions",
        title: "AI news & best models for your PC (online)…",
        meta: `${modKey}+Shift+I`,
        keywords: "news radar best model leaderboard coding reasoning arxiv huggingface ollama",
        run: () => setOverlay({ kind: "intel" }),
      },
      { id: "lab", group: "Actions", title: "Test my model (with vs without Clockwork)…", meta: `${modKey}+Shift+L`, keywords: "benchmark test proof compound raw", run: () => setOverlay({ kind: "lab" }) },
      {
        id: "bench",
        group: "Actions",
        title: "My test questions: check models on your own questions…",
        meta: `${modKey}+Shift+G`,
        keywords: "regulator bench golden set regression test cases certificate calibration confidence horologist tune prompt",
        run: () => setOverlay({ kind: "bench" }),
      },
      {
        id: "writing-bench",
        group: "Actions",
        title: "Which model writes best…",
        keywords: "best writer writing email reply summary pdf research academic judge compare blind a/b checklist",
        run: () => setOverlay({ kind: "writing" }),
      },
      { id: "history", group: "Actions", title: "Your chats", keywords: "history conversations old find", meta: `${modKey}+B`, run: () => setOverlay({ kind: "history" }) },
      { id: "engines", group: "Actions", title: "Models & engines (download, start, memory)…", keywords: "ollama lm studio llama vllm settings engines vram catalog", run: () => setOverlay({ kind: "engines" }) },
      { id: "delegate", group: "Actions", title: mode === "chat" ? "Do the next message as a task" : "Back to chat", meta: `${modKey}+Shift+D`, keywords: "delegate plan run agent folder", run: () => setMode(mode === "chat" ? "delegate" : "chat") },
      ...(engines ?? []).filter((e) => !e.reachable && e.canStart).map((e) => ({ id: `start-${e.id}`, group: "Actions", title: `Start ${e.label}`, keywords: "run launch engine", run: () => void startEngine(e.id) })),
      {
        id: "shield",
        group: "Actions",
        title: "Keep my PC smooth while the AI works",
        keywords: "stutter lag priority affinity windows shield belownormal",
        run: () => {
          void api
            .applyCoTenancyShield()
            .then((r) => setToast({ id: Date.now(), message: r.message }))
            .catch(() => setToast({ id: Date.now(), message: "Couldn't lower the AI engine's priority. Try again after starting it." }));
        },
      },
      {
        id: "download",
        group: "Actions",
        title: "Download a model…",
        keywords: "pull install get new model ollama catalog",
        run: () => openCatalog(),
      },
      { id: "editor", group: "Actions", title: "Edit text with suggestions…", keywords: "edit proofread grammar rewrite improve suggestions track changes essay paper email", run: () => setOverlay({ kind: "editor" }) },
      { id: "research", group: "Actions", title: "Research report…", keywords: "research report sources citations papers literature review web search ieee", run: () => setOverlay({ kind: "research", question: "" }) },
      { id: "quiz", group: "Actions", title: "Quiz me on a document…", keywords: "learn study remember questions flashcards exam repeat review", run: () => setOverlay({ kind: "quiz" }) },
      { id: "skills", group: "Actions", title: "Skills…", keywords: "skill instructions import folder custom prompt write", run: openSkills },
      { id: "tasks", group: "Actions", title: "Your tasks…", keywords: "runs delegate list approve history", run: openTasks },
      { id: "review", group: "Actions", title: "Review email changes…", keywords: "drafts labels approve morning inbox set aside", ...(reviewCount ? { meta: `${reviewCount} waiting` } : {}), run: openReview },
      { id: "outcomes", group: "Actions", title: "What came of it: the last four weeks…", keywords: "results outcomes history statistics drafts kept finished failed", run: () => setOverlay({ kind: "outcomes" }) },
      { id: "schedules", group: "Actions", title: "Scheduled tasks…", keywords: "schedule repeat daily morning every weekday recurring automatic timer", run: () => setOverlay({ kind: "schedules", goal: "" }) },
      { id: "workspaces", group: "Actions", title: "Project folders…", keywords: "folders workspaces delegate rag instincts rules mcp tools", run: () => setOverlay({ kind: "workspaces" }) },
      { id: "connect-gmail", group: "Actions", title: gmailConnected ? "Gmail accounts…" : "Connect Gmail…", keywords: "gmail email inbox mail google connect account", run: () => setOverlay({ kind: "connections", focus: "gmail" }) },
      { id: "sort-inbox", group: "Actions", title: "Sort my inbox (task)…", keywords: "gmail email inbox triage unread drafts replies", run: () => (gmailConnected ? tryInbox() : setOverlay({ kind: "connections", focus: "gmail" })) },
      { id: "web-research", group: "Actions", title: "Web research settings…", keywords: "web internet online search brave scholar papers arxiv wikipedia", run: () => setOverlay({ kind: "connections", focus: "web" }) },
      { id: "task-models", group: "Actions", title: "Models for task steps…", keywords: "faster worker escalation gear train roles small large model", run: () => setOverlay({ kind: "workspaces", section: "task-models" }) },
      {
        id: "effort",
        group: "Actions",
        title: `Thinking: ${prefs.effort} → ${nextEffort}`,
        keywords: "reasoning thinking instant balanced deep auto",
        run: () => setPrefs({ effort: nextEffort }),
      },
    ];
    for (const a of available) {
      const resident = status?.resident.some((r) => r.provider === a.provider && r.model === a.model);
      const isSelected = selection?.provider === a.provider && selection.model === a.model;
      const cert = certificateView(certificates.get(modelKey(a)), (iso) => new Date(iso).toLocaleDateString());
      list.push({
        id: `model-${a.provider}-${a.model}`,
        group: "Models",
        title: `${a.model}${mainModel === a && fastModel !== a ? " (main)" : fastModel === a && mainModel !== a ? " (fast)" : ""}`,
        keywords: `model ${a.provider} ${a.info.family ?? ""} ${a.info.parameterSize ?? ""}`,
        meta: isSelected ? "in use" : a.remote ? "runs on Ollama's servers" : resident ? "loaded" : a.provider === "ollama" ? `${formatBytes(a.info.sizeBytes)} · ~${formatSeconds(estimateLoadMs(a.info.sizeBytes))} to load` : a.provider,
        ...(cert.badge ? { badge: { label: cert.badge, title: cert.badgeTitle, tone: cert.tone } } : {}),
        run: () => selectModel(a.provider, a.model),
      });
    }
    for (const r of runs.slice(0, 20)) {
      list.push({ id: `run-${r.id}`, group: "Tasks", title: `Open task: ${r.goal}`, meta: taskLine(r), run: () => setActiveRunId(r.id) });
    }
    for (const theme of ThemeId.options) {
      list.push({ id: `theme-${theme}`, group: "Theme", title: `Theme: ${THEME_LABELS[theme]}`, meta: prefs.theme === theme ? "current" : "", run: () => setPrefs({ theme }) });
    }
    for (const c of (conversations ?? []).filter((c) => !hidden.has(c.id)).slice(0, 50)) {
      list.push({ id: `conv-${c.id}`, group: "Chats", title: c.title, run: () => openConversation(c.id) });
    }
    return list;
  }, [openCatalog, engines, startEngine, available, certificates, status?.resident, selection, mainModel, fastModel, mode, runs, prefs.effort, prefs.layout, prefs.theme, conversations, hidden, newConversation, selectModel, setPrefs, gmailConnected, tryInbox, openTasks, openSkills, openConversation, openReview, reviewCount]);

  const onToggleAtelierAutoFollow = useCallback((atelierAutoFollow: boolean) => setPrefs({ atelierAutoFollow }), [setPrefs]);
  const onAtelierFrameModeChange = useCallback((atelierFrameMode: AtelierFrameMode) => setPrefs({ atelierFrameMode }), [setPrefs]);
  const onExitAtelierFullscreen = useCallback(() => setPrefs({ layout: "split" }), [setPrefs]);
  const onAtelierWorkspaceChange = useCallback((id: string) => setPrefs({ workspaceId: id }), [setPrefs]);
  const onAtelierSendChat = useCallback((text: string) => onSend(text), [onSend]);
  const onAtelierDelegate = useCallback((goal: string) => onDelegate(goal), [onDelegate]);

  const folders = {
    workspaces,
    workspaceId,
    onWorkspaceChange: (id: string) => setPrefs({ workspaceId: id }),
    onUseNotesFolder: () => void useNotesFolder(),
    onAddFolder: () => setOverlay({ kind: "workspaces" }),
  };
  const warningCount = (engines ?? []).reduce((n, e) => n + e.warnings.length, 0);
  const visibleConversations = conversations?.filter((c) => !hidden.has(c.id)) ?? null;

  return (
    <div className="desk">
      <Escapement
        status={status}
        connected={connected}
        selection={selection}
        engineReachable={selection !== null}
        enginesLoading={engines === null}
        warningCount={warningCount}
        layout={prefs.layout}
        onLayoutChange={(layout) => setPrefs({ layout })}
        onOpenModels={chooseModel}
        onOpenDeck={() => setOverlay({ kind: "deck", query: "" })}
        onOpenEngines={() => setOverlay({ kind: "engines" })}
        onOpenHistory={() => setOverlay({ kind: "history" })}
        onOpenLab={() => setOverlay({ kind: "lab" })}
        onOpenIntel={() => setOverlay({ kind: "intel" })}
        onOpenBench={() => setOverlay({ kind: "bench" })}
        onOpenWriting={() => setOverlay({ kind: "writing" })}
        onOpenResearch={() => setOverlay({ kind: "research", question: "" })}
        onOpenEditor={() => setOverlay({ kind: "editor" })}
        onOpenQuiz={() => setOverlay({ kind: "quiz" })}
        onOpenSkills={openSkills}
        onOpenWorkspaces={() => setOverlay({ kind: "workspaces" })}
        onOpenConnections={() => setOverlay({ kind: "connections", focus: null })}
        onOpenTasks={openTasks}
        liveTaskCount={runs.filter((r) => !isTerminalTask(r.state)).length}
        downloads={downloads}
        onOpenReview={openReview}
        onOpenApprovals={() => {
          void loadRuns().then((list) => {
            const waiting = waitingTasks(list)[0];
            if (waiting) setActiveRunId(waiting.id);
            requestAnimationFrame(() => document.querySelector<HTMLElement>(".gate, .plan button")?.focus());
          });
        }}
      />
      <main
        className="desk__main"
        data-layout={prefs.layout}
        data-ledger={activeRunId && prefs.layout !== "atelier" ? "open" : "closed"}
      >
        {prefs.layout !== "atelier" ? (
          <Thread
            stepModel={prefs.workerModel?.model ?? null}
            thread={thread}
            jumpTo={jumpTo}
            status={status}
            selectionLabel={selection ? `${selection.model}` : null}
            blockedReason={blockedReason}
            queuedText={queued?.content ?? null}
            queuedElsewhere={queued !== null && queued.conversationId !== conversationId}
            onEditQueued={editQueued}
            folderState={activeWorkspace ? { name: activeWorkspace.name, search: folderSearch(activeWorkspace, preparingId) } : null}
            onPrepareFolder={() => activeWorkspace && void prepareFolder(activeWorkspace.id)}
            onOpenTaskModels={() => setOverlay({ kind: "workspaces", section: "task-models" })}
            canQueueWhileBlocked={stage === "no_model" || stage === "downloading" || stage === "no_engine"}
            blockedActionLabel={stage === "no_model" ? "Choose a model" : stage === "downloading" ? "See progress" : "Set up"}
            effort={prefs.effort}
            onEffortChange={(effort) => setPrefs({ effort })}
            groundInWorkspace={prefs.groundInWorkspace}
            onGroundInWorkspaceChange={(groundInWorkspace) => setPrefs({ groundInWorkspace })}
            writingMode={prefs.writingMode}
            onWritingModeChange={(writingMode) => setPrefs({ writingMode })}
            skills={skills ?? []}
            skill={skill}
            onSkillChange={chooseSkill}
            onOpenSkills={openSkills}
            onQuiz={() => setOverlay({ kind: "quiz" })}
            webResearch={prefs.webResearch}
            onWebResearchChange={(webResearch) => setPrefs({ webResearch })}
            onSend={onSend}
            onLookUp={onLookUp}
            onRemoveDocument={() => void removeDocument()}
            largerModel={largerModel?.model ?? null}
            onUseLargerModel={() => largerModel && selectModel(largerModel.provider, largerModel.model)}
            onStop={stop}
            onDismissError={dismissError}
            onOpenEngines={stage === "no_model" ? openCatalog : () => setOverlay({ kind: "engines" })}
            onRetryLoad={() => conversationId && void reload(conversationId)}
            mode={mode}
            onModeChange={setMode}
            workspaces={workspaces}
            workspaceId={workspaceId}
            onWorkspaceChange={(id) => setPrefs({ workspaceId: id })}
            onOpenWorkspaces={() => setOverlay({ kind: "workspaces" })}
            onOpenSchedules={(goal) => setOverlay({ kind: "schedules", goal })}
            onOpenEditor={(text) => setOverlay({ kind: "editor", ...(text ? { text } : {}) })}
            onConnectGmail={() => setOverlay({ kind: "connections", focus: "gmail" })}
            onDelegate={onDelegate}
            gmailConnected={gmailConnected}
            seed={composerSeed}
            onSeedUsed={() => setComposerSeed(null)}
            onUseNotesFolder={() => void useNotesFolder()}
            onGetImageModel={() => void getImageModel()}
            renderHome={(fill, actions) => (
              <Home
                selection={selection}
                status={status}
                conversations={visibleConversations ?? []}
                enginesLoading={engines === null}
                conversationsLoading={visibleConversations === null}
                runs={runs}
                review={review ?? []}
                onOpenReview={openReview}
                blockedReason={blockedReason}
                stage={stage}
                engines={engines}
                recommended={recommended}
                quickStart={quickStart}
                activeDownload={activeDownload}
                stoppedDownload={stoppedDownload(downloads)}
                canDownloadHere={pullTarget(engines) !== null}
                scanning={scanning}
                startingEngine={starting !== null}
                setupError={setupError ?? scanError}
                onStartEngine={(id) => void startEngine(id)}
                onDownloadModel={(id) => void downloadModel(id)}
                onRescan={() => void rescan(true)}
                onSayHello={() => {
                  setMode("chat");
                  fill("Hi! What can you help me with?");
                }}
                onStarter={(starterMode, text, prepare) => {
                  if (prepare === "research") return setOverlay({ kind: "research", question: "" });
                  setMode(starterMode);
                  fill(text);
                  // A style left on from an earlier message would change what the example shows.
                  if (starterMode === "chat") setPrefs({ writingMode: "normal" });
                  if (prepare === "pick-file") requestAnimationFrame(actions.pickFile);
                  if (prepare === "gmail" && !gmailConnected) setOverlay({ kind: "connections", focus: "gmail" });
                }}
                onOpenConversation={openConversation}
                onOpenRun={setActiveRunId}
                onChooseModel={chooseModel}
                onDownload={openCatalog}
                onOpenEngines={() => setOverlay({ kind: "engines" })}
                onOpenHistory={() => setOverlay({ kind: "history" })}
                onOpenLab={() => setOverlay({ kind: "lab" })}
                onOpenAtelier={() => setPrefs({ layout: "split" })}
                onOpenIntel={() => setOverlay({ kind: "intel" })}
              />
            )}
          />
        ) : null}
        {activeRunId && prefs.layout !== "atelier" ? (
          <RunLedger
            taskId={activeRunId}
            sharedView={observedTaskId === activeRunId ? sharedTaskView : undefined}
            sharedConnected={observedTaskId === activeRunId ? sharedTaskConnected : undefined}
            onUpdateView={observedTaskId === activeRunId ? setSharedTaskView : undefined}
            onClose={() => (setActiveRunId(null), void loadRuns())}
            onSwitchTask={(nextId) => (setActiveRunId(nextId), void loadRuns())}
            onToast={(message) => setToast({ id: Date.now(), message })}
            onRepeat={(goal) => setOverlay({ kind: "schedules", goal })}
            onReview={openReview}
          />
        ) : null}
        {prefs.layout !== "desk" ? (
          <Suspense
            fallback={
              <section className="atelier atelier--loading" aria-busy="true">
                <p>Loading the 3D office view…</p>
              </section>
            }
          >
            <AtelierFloor
              theme={prefs.theme}
              fullscreen={prefs.layout === "atelier"}
              autoFollow={prefs.atelierAutoFollow}
              onToggleAutoFollow={onToggleAtelierAutoFollow}
              frameMode={prefs.atelierFrameMode}
              onFrameModeChange={onAtelierFrameModeChange}
              onExitFullscreen={onExitAtelierFullscreen}
              status={status}
              connected={connected}
              selectedModel={selection ? selection.model : null}
              draft={thread.draft}
              messages={thread.messages}
              conversation={thread.conversation}
              activeTask={sharedTaskView}
              recentRuns={runs}
              activeWorkspace={activeWorkspace}
              workspaces={workspaces}
              workspaceId={workspaceId}
              onWorkspaceChange={onAtelierWorkspaceChange}
              onSelectRun={setActiveRunId}
              effort={prefs.effort}
              onSendChat={onAtelierSendChat}
              onStopChat={stop}
              onDelegateTask={onAtelierDelegate}
            />
          </Suspense>
        ) : null}
      </main>

      <CommandDeck
        open={overlay.kind === "deck"}
        initialQuery={overlay.kind === "deck" ? overlay.query : ""}
        scope={overlay.kind === "deck" ? overlay.scope : undefined}
        commands={commands}
        onClose={close}
      />
      <HistoryDrawer
        open={overlay.kind === "history"}
        conversations={visibleConversations}
        loadError={historyError}
        currentId={conversationId}
        hiddenIds={hidden}
        onClose={close}
        onOpen={openConversation}
        onNew={newConversation}
        onDelete={deleteConversation}
        onRetry={() => void loadConversations()}
      />
      <EnginesSheet
        open={overlay.kind === "engines"}
        engines={engines}
        scanning={scanning}
        scanError={scanError}
        status={status}
        selected={selection}
        downloads={downloads}
        starting={starting}
        onStart={(id) => void startEngine(id)}
        onClose={close}
        onRescan={() => void rescan(true)}
        onSelect={(p, m) => selectModel(p, m)}
      />

      <ConnectionsSheet
        open={overlay.kind === "connections"}
        focus={overlay.kind === "connections" ? overlay.focus : null}
        onClose={close}
        onTryInbox={tryInbox}
      />

      <WorkspacesSheet
        open={overlay.kind === "workspaces"}
        workspaces={workspaces}
        preparingId={preparingId}
        onUseNotesFolder={() => void useNotesFolder()}
        onClose={close}
        onChanged={() => void loadWorkspaces()}
        taskModels={
          <GearTrainPicker
            expanded={overlay.kind === "workspaces" && overlay.section === "task-models"}
            installed={installedRefs}
            planner={selection ? { provider: selection.provider, model: selection.model } : null}
            worker={prefs.workerModel}
            escalation={prefs.escalationModel}
            onChange={setPrefs}
          />
        }
      />

      <TasksSheet
        open={overlay.kind === "tasks"}
        runs={runs}
        onOpenRun={openRun}
        onNewTask={() => {
          close();
          showChat();
          setMode("delegate");
          requestAnimationFrame(() => document.getElementById("composer-input")?.focus());
        }}
        onOpenSchedules={() => setOverlay({ kind: "schedules", goal: "" })}
        onOpenOutcomes={() => setOverlay({ kind: "outcomes" })}
        onClose={close}
      />

      <ReviewSheet open={overlay.kind === "review"} runs={review} onChanged={() => (void loadReview(), void loadRuns())} onOpenRun={openRun} onClose={close} />

      <OutcomesSheet open={overlay.kind === "outcomes"} onClose={close} />

      <EditorSheet open={overlay.kind === "editor"} initialText={overlay.kind === "editor" ? overlay.text : undefined} onGetModel={getModel} selection={selection ? { provider: selection.provider, model: selection.model } : null} onClose={close} />

      <SkillsSheet
        open={overlay.kind === "skills"}
        skills={skills}
        activeId={skillId}
        onUse={(id) => {
          chooseSkill(id);
          if (id) (setMode("chat"), showChat(), close());
        }}
        onChanged={loadSkills}
        onClose={close}
      />

      <QuizSheet
        open={overlay.kind === "quiz"}
        chatDocument={conversationId && thread.document ? { conversationId, name: thread.document.name } : null}
        selection={selection && !selection.remote ? { provider: selection.provider, model: selection.model } : null}
        onGetModel={getModel}
        onClose={close}
      />

      <ResearchSheet
        open={overlay.kind === "research"}
        initialQuestion={overlay.kind === "research" ? overlay.question : ""}
        folders={folders}
        preparingId={preparingId}
        onPrepareFolder={(id) => void prepareFolder(id)}
        onOpenInEditor={(text) => setOverlay({ kind: "editor", text })}
        onOpenWebSettings={() => setOverlay({ kind: "connections", focus: "web" })}
        onGetModel={getModel}
        selection={selection ? { provider: selection.provider, model: selection.model } : null}
        onClose={close}
      />

      <ScheduleSheet
        open={overlay.kind === "schedules"}
        initialGoal={overlay.kind === "schedules" ? overlay.goal : ""}
        folders={folders}
        onGetModel={getModel}
        planner={selection ? { provider: selection.provider, model: selection.model } : null}
        roles={selection ? buildTaskRoles({ provider: selection.provider, model: selection.model }, { worker: prefs.workerModel, escalation: prefs.escalationModel }, installedRefs) : undefined}
        webResearch={prefs.webResearch}
        onOpenRun={openRun}
        onClose={close}
      />

      <IntelligenceLabSheet
        onGetModel={getModel}
        open={overlay.kind === "lab"}
        selection={selection ? { provider: selection.provider, model: selection.model } : null}
        onClose={close}
      />

      <RegulatorBenchSheet
        open={overlay.kind === "bench"}
        models={installedRefs}
        selection={selection ? { provider: selection.provider, model: selection.model } : null}
        onCertificatesChanged={() => void loadCertificates()}
        onClose={close}
      />

      <WritingBenchSheet
        onGetModels={openCatalog}
        open={overlay.kind === "writing"}
        models={installedRefs}
        skills={skills ?? []}
        selection={selection ? { provider: selection.provider, model: selection.model } : null}
        onClose={close}
      />

      <IntelRadarSheet
        open={overlay.kind === "intel"}
        status={status}
        engines={engines}
        onPullOllamaModel={(tag) => {
          void api
            .startDownload("ollama", tag)
            .then(() => setToast({ id: Date.now(), message: `Started downloading ${tag} in Ollama.` }))
            .catch((err: unknown) => setToast({ id: Date.now(), message: err instanceof ApiError ? err.message : `Couldn't pull ${tag}.` }));
        }}
        onClose={close}
      />

      {/* A modal <dialog> sits in the top layer and makes everything outside it inert, so a toast in the page body
          (e.g. "Deleted … Undo" from the History drawer) would sit dimmed and unclickable under it. Render the toast
          inside the topmost open dialog instead. */}
      {createPortal(
      <div className="toast-region" role="status" aria-live="polite">
        {toast ? (
          <div className="toast" key={toast.id}>
            <span>{toast.message}</span>
            {toast.action ? (
              <button type="button" className="btn" onClick={toast.action.run}>
                {toast.action.label}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>,
        (overlay.kind !== "none" ? [...document.querySelectorAll<HTMLElement>("dialog[open]")].at(-1) : undefined) ?? document.body,
      )}
    </div>
  );
}
