import {allowNavigation} from './lib/unsaved.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppState, Conversation, Vendor } from "../../shared/types.ts";
import { api, errorText } from "./lib/api.ts";
import { connectEvents, createBus, createDebouncer, type ConnectionState } from "./lib/events.ts";
import { readStored, writeStored } from "./lib/storage.ts";
import { AppContext, routeFromHash, routeToHash, type AppContextValue, type Route } from "./context.ts";
import { Sidebar } from "./components/Sidebar.tsx";
import { Dialog } from "./components/Dialog.tsx";
import { InlineError, useMediaQuery } from "./components/common.tsx";
import { ChatView } from "./views/ChatView.tsx";
import { SearchView } from "./views/SearchView.tsx";
import { SettingsView } from "./views/SettingsView.tsx";
import { UsageStatisticsView } from './views/UsageStatisticsView.tsx';

import {ConnectionsView} from "./views/ConnectionsView.tsx";

export function App() {
  const bus = useMemo(createBus, []);
  const [state, setState] = useState<AppState | null>(null);
  const [modelJobs,setModelJobs]=useState<Partial<Record<Vendor,number>>>({});
  // Keep requests pending across both @ changes and navigation to another chat.
  const markModelOperation=useCallback((vendor:Vendor,delta:1|-1)=>setModelJobs(prior=>({...prior,[vendor]:Math.max(0,(prior[vendor]??0)+delta)})),[]);
  const [stateError, setStateError] = useState<string | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [route, setRoute] = useState<Route>(() => routeFromHash(window.location.hash));
  const narrow = useMediaQuery("(max-width: 899.98px)");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readStored("t3p.sidebarCollapsed", false));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [renaming, setRenaming] = useState<Conversation | null>(null);
  const [deleting, setDeleting] = useState<Conversation | null>(null);

  const navigate = useCallback((next: Route) => {
    if(!allowNavigation())return;
    const hash = routeToHash(next);
    if (window.location.hash !== hash) window.location.hash = hash;
    setRoute(next);
    setDrawerOpen(false);
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const reloadState = useCallback(async () => {
    try {
      setState(await api<AppState>("/api/state"));
      setStateError(null);
    } catch (error) {
      setStateError(errorText(error));
    }
  }, []);

  useEffect(() => {
    const theme = state?.settings.ui.theme;
    document.documentElement.dataset.theme = theme ?? readStored<string>("heroes.login.theme", "light");
    // The sign-in screen opens in the same theme the owner last used.
    if (theme) writeStored("heroes.login.theme", theme);
  }, [state?.settings.ui.theme]);

  const reloadConversations = useCallback(async () => {
    try {
      setConversations(await api<Conversation[]>("/api/conversations"));
    } catch {
      // The sidebar keeps the last list; the next event or reconnect refetches.
    }
  }, []);

  useEffect(() => {
    void reloadState();
    void reloadConversations();
    const debounce = createDebouncer(100);
    const stop = connectEvents({
      onState: setConnection,
      shouldRetry: async () => {
        try {
          await api("/api/state");
          return true;
        } catch (error) {
          if ((error as { status?: number }).status === 401) {
            setConnection("stale");
            return false;
          }
          return true;
        }
      },
      onReconnect: () => {
        void reloadState();
        void reloadConversations();
        bus.emit({ type: "reconnected" });
      },
      onEvent: (event) => {
        if (event.type === "conversations") debounce.run("conversations", () => void reloadConversations());
        if (event.type === "auth") debounce.run("state", () => void reloadState());
        bus.emit(event);
      },
    });
    return () => {
      stop();
      debounce.cancelAll();
    };
  }, [bus, reloadConversations, reloadState]);

  const showedSetup=useRef(false);
  useEffect(()=>{if(state&&!showedSetup.current){showedSetup.current=true;if(!Object.values(state.auth).some(a=>a?.state==='ok'))navigate({view:'connections'});}},[state,navigate]);
  const newChat = useCallback(async () => {
    // Reuse a conversation that was created but never used, so repeated clicks do not pile up empty chats.
    const unused = conversations.find((c) => c.title === "新しいチャット" && c.createdAt === c.updatedAt);
    if (unused) {
      navigate({ view: "chat", id: unused.id });
      return;
    }
    try {
      const created = await api<Conversation>("/api/conversations", { method: "POST", body: {} });
      setConversations((list) => [created, ...list.filter((c) => c.id !== created.id)]);
      navigate({ view: "chat", id: created.id });
    } catch (error) {
      window.alert(errorText(error));
    }
  }, [conversations, navigate]);

  const toggleSidebar = useCallback(() => {
    if (narrow) {
      setDrawerOpen((v) => !v);
      return;
    }
    setSidebarCollapsed((v) => {
      writeStored("t3p.sidebarCollapsed", !v);
      return !v;
    });
  }, [narrow]);

  const showSidebar = narrow ? drawerOpen : !sidebarCollapsed;

  useEffect(() => {
    if (!narrow || !drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [narrow, drawerOpen]);

  const value: AppContextValue = {
    bus,
    state,
    modelJobs,
    markModelOperation,
    stateError,
    conversations,
    connection,
    route,
    navigate,
    reloadState,
    reloadConversations,
    newChat,
    renameConversation: setRenaming,
    deleteConversation: setDeleting,
    sidebarHidden: !showSidebar || narrow,
    toggleSidebar,
    narrow,
  };

  return (
    <AppContext.Provider value={value}>
      <div className={`app${narrow ? " is-narrow" : ""}${showSidebar ? " has-sidebar" : ""}`}>
        {showSidebar && narrow && <div className="scrim" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}
        {showSidebar && <Sidebar onToggle={toggleSidebar} narrow={narrow} />}
        <div className="main">
          {connection === "lost" && (
            <div className="connection-banner" role="status">
              サーバーとの接続が切れています。再接続を試みています…
            </div>
          )}
          {connection === "stale" && (
            <div className="connection-banner" role="alert">
              アプリが再起動されました。画面を再読み込みしてください。
              <button type="button" className="link-btn" onClick={() => window.location.reload()}>
                再読み込み
              </button>
            </div>
          )}
          {route.view === "chat" && <ChatView key={route.id} conversationId={route.id} />}
          {route.view === "home" && <ChatView key="home" conversationId={null} />}
          {route.view === "search" && <SearchView />}
          {route.view === "connections" && <ConnectionsView />}
          {route.view === "settings" && <SettingsView />}
          {route.view === "statistics" && <UsageStatisticsView />}
        </div>
      </div>
      <RenameDialog conversation={renaming} onClose={() => setRenaming(null)} onDone={reloadConversations} />
      <DeleteDialog
        conversation={deleting}
        onClose={() => setDeleting(null)}
        onDone={async (deleted) => {
          await reloadConversations();
          if (route.view === "chat" && route.id === deleted.id) navigate({ view: "home" });
        }}
      />
    </AppContext.Provider>
  );
}

function RenameDialog({ conversation, onClose, onDone }: { conversation: Conversation | null; onClose: () => void; onDone: () => Promise<void> }) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (conversation) {
      setTitle(conversation.title);
      setError(null);
      window.setTimeout(() => input.current?.select(), 0);
    }
  }, [conversation]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!conversation) return;
    setBusy(true);
    try {
      await api(`/api/conversations/${encodeURIComponent(conversation.id)}`, { method: "PATCH", body: { title } });
      await onDone();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!conversation} title="名前を変更" onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <label className="field">
          <span className="field-label">チャットの名前</span>
          <input ref={input} className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <InlineError message={error} />
        <div className="dialog-actions">
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !title.trim()}>
            保存
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteDialog({
  conversation,
  onClose,
  onDone,
}: {
  conversation: Conversation | null;
  onClose: () => void;
  onDone: (deleted: Conversation) => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setError(null), [conversation]);
  const confirm = async () => {
    if (!conversation) return;
    setBusy(true);
    try {
      await api(`/api/conversations/${encodeURIComponent(conversation.id)}`, { method: "DELETE" });
      await onDone(conversation);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!conversation} title="チャットを削除" onClose={onClose}>
      <div className="stack">
        <p className="muted-text">
          「{conversation?.title}」を削除します。やり取りと結論はすべて消え、元に戻せません。
        </p>
        <InlineError message={error} />
        <div className="dialog-actions">
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            キャンセル
          </button>
          <button type="button" className="btn btn-danger" onClick={confirm} disabled={busy}>
            削除する
          </button>
        </div>
      </div>
    </Dialog>
  );
}
