import { useApp } from "../context.ts";
import {ProviderToggle} from './ProviderToggle.tsx';
import { Menu } from "./Menu.tsx";
import { IconDots, IconPencil, IconPlus, IconSearch, IconSidebar, IconSliders, IconTrash } from "./icons.tsx";

import {logoutLocal} from "../LocalLogin.tsx";

export function Sidebar({ onToggle, narrow }: { onToggle: () => void; narrow: boolean }) {
  const { conversations, route, navigate, newChat, renameConversation, deleteConversation, connection } = useApp();
  const activeId = route.view === "chat" ? route.id : null;
  return (
    <aside className={narrow ? "sidebar sidebar-drawer" : "sidebar"} aria-label="サイドバー">
      <div className="sidebar-top">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            H
          </span>
          <span className="brand-name">Chat With AI Heroes</span>
        </div>
        <button type="button" className="icon-btn" aria-label="サイドバーを閉じる" title="サイドバーを閉じる" onClick={onToggle}>
          <IconSidebar size={18} />
        </button>
      </div>

      <nav className="side-nav" aria-label="メニュー">
        <button className="side-item" aria-current={route.view === "connections" ? "page" : undefined} onClick={()=>navigate({view:"connections"})}><IconExchangeLabel/>AI接続</button>
        <button type="button" className="side-item side-new" onClick={() => void newChat()}>
          <span className="new-dot" aria-hidden="true">
            <IconPlus size={15} strokeWidth={2.2} />
          </span>
          新しいチャット
        </button>
        <button
          type="button"
          className="side-item"
          aria-current={route.view === "search" ? "page" : undefined}
          onClick={() => navigate({ view: "search" })}
        >
          <IconSearch />
          チャットを検索
        </button>
        <button type="button" className="side-item" aria-current={route.view === 'statistics' ? 'page' : undefined} onClick={() => navigate({view:'statistics'})}>
          <IconSliders />アプリ内の利用統計
        </button>
        <button
          type="button"
          className="side-item"
          aria-current={route.view === "settings" ? "page" : undefined}
          onClick={() => navigate({ view: "settings" })}
        >
          <IconSliders />
          設定
        </button>
      </nav>

      <div className="side-heading" id="recent-heading">
        最近
      </div>
      <ul className="recent" aria-labelledby="recent-heading">
        {conversations.length === 0 && <li className="recent-empty">まだ会話はありません</li>}
        {conversations.map((conversation) => (
          <li key={conversation.id} className={conversation.id === activeId ? "recent-row is-active" : "recent-row"}>
            <button
              type="button"
              className="recent-item"
              aria-current={conversation.id === activeId ? "page" : undefined}
              title={conversation.title}
              onClick={() => navigate({ view: "chat", id: conversation.id })}
            >
              <span className="recent-title">{conversation.title}</span>
            </button>
            <Menu
              label={`「${conversation.title}」の操作`}
              triggerClassName="icon-btn recent-menu"
              trigger={<IconDots size={16} />}
              items={[
                { label: "名前を変更", icon: <IconPencil size={15} />, onSelect: () => renameConversation(conversation) },
                { label: "削除", icon: <IconTrash size={15} />, danger: true, onSelect: () => deleteConversation(conversation) },
              ]}
            />
          </li>
        ))}
      </ul>

      <section className="provider-controls" aria-label="AI利用の切替">
        <span className="muted-small">このアプリで使う</span>
        {(['gpt','claude'] as const).map(vendor=><ProviderToggle key={vendor} vendor={vendor}/>)}
        <small>OFFにすると、そのAIには送りません。設定とキーは残ります。</small>
      </section>

      <button className="side-item" onClick={()=>void logoutLocal().catch(()=>{})}>ログアウト（実行中の仕事も停止）</button>
      <div className="side-footer">
        <span className="avatar" aria-hidden="true">
          あ
        </span>
        <div className="side-footer-text">
          <span className="strong">あなた</span>
          <span className="muted-small">{connection === "lost" ? "サーバーに再接続中…" : connection === "stale" ? "再読み込みが必要です" : "このPCで実行中"}</span>
        </div>
      </div>
    </aside>
  );
}

function IconExchangeLabel(){return <span aria-hidden="true">↔</span>;}
