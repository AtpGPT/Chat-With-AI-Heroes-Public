import type { ReactNode } from "react";
import { useApp } from "../context.ts";
import { IconMenu } from "./icons.tsx";

/** Top bar of every view. Shows the "open sidebar" button when the sidebar is hidden. */
export function ViewHeader({ title, actions, titleId }: { title: ReactNode; actions?: ReactNode; titleId?: string }) {
  const { sidebarHidden, toggleSidebar, narrow } = useApp();
  return (
    <header className="view-header">
      {sidebarHidden && (
        <button
          type="button"
          className="icon-btn"
          aria-label={narrow ? "メニューを開く" : "サイドバーを開く"}
          title={narrow ? "メニューを開く" : "サイドバーを開く"}
          onClick={toggleSidebar}
        >
          <IconMenu size={18} />
        </button>
      )}
      <h1 className="view-title" id={titleId}>
        {title}
      </h1>
      {actions && <div className="view-actions">{actions}</div>}
    </header>
  );
}
