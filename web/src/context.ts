import { createContext, useContext } from "react";
import type { AppState, Conversation, Vendor } from "../../shared/types.ts";
import type { Bus, ConnectionState } from "./lib/events.ts";

export type Route =
  | { view: "home" }
  | { view: "chat"; id: string }
  | { view: "search" }
  | { view: "subscription" }
  | { view: "statistics" }
  | { view: "settings" }
  | { view: "connections" };

export type AppContextValue = {
  bus: Bus;
  state: AppState | null;
  modelJobs: Partial<Record<Vendor,number>>;
  markModelOperation: (vendor:Vendor,delta:1|-1)=>void;
  stateError: string | null;
  conversations: Conversation[];
  connection: ConnectionState;
  route: Route;
  navigate: (route: Route) => void;
  reloadState: () => Promise<void>;
  reloadConversations: () => Promise<void>;
  newChat: () => Promise<void>;
  renameConversation: (conversation: Conversation) => void;
  deleteConversation: (conversation: Conversation) => void;
  /** True when the sidebar is hidden (collapsed on desktop, or closed drawer on narrow screens). */
  sidebarHidden: boolean;
  toggleSidebar: () => void;
  narrow: boolean;
};

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("AppContext is missing");
  return value;
}

export function routeToHash(route: Route): string {
  switch (route.view) {
    case "chat":
      return `#/c/${encodeURIComponent(route.id)}`;
    case "home":
      return "#/";
    default:
      return `#/${route.view}`;
  }
}

export function routeFromHash(hash: string): Route {
  const path = hash.replace(/^#/, "");
  const chat = /^\/c\/([^/]+)$/.exec(path);
  if (chat) return { view: "chat", id: decodeURIComponent(chat[1]!) };
  if (path === "/search") return { view: "search" };
  if (path === "/connections") return {view:"connections"};
  if (path === "/settings") return { view: "settings" };
  // 4.0.0: the subscription usage page was removed with the CLIs; an old link opens 「AI接続」.
  if (path === "/subscription") return { view: "connections" };
  if (path === "/statistics") return { view: "statistics" };
  return { view: "home" };
}
