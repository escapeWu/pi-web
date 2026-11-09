"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";

/**
 * The file tree menu's name prompt (New File, New Folder, Rename), shown as
 * the menu's own body in place of its items, like the worktree menu's "New
 * worktree…" form (components/WorktreeCreateForm.tsx, whose styles it shares).
 * A rename opens with the name filled in and the part before the extension
 * selected, as editors do.
 */
export function FileNameForm({
  heading,
  initialName = "",
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  heading: string;
  initialName?: string;
  busy: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initialName);
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmed = name.trim();
  const submit = () => {
    if (trimmed && !busy) onSubmit(trimmed);
  };

  useEffect(() => {
    const input = inputRef.current;
    if (!input || !initialName) return;
    const dot = initialName.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : initialName.length);
    // Only on mount: the name is then the user's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="sidebar-worktree-form">
      <div className="sidebar-menu-header">{heading}</div>
      <input
        ref={inputRef}
        className="sidebar-worktree-input"
        data-sidebar-menu-autofocus=""
        value={name}
        readOnly={busy}
        autoComplete="off"
        spellCheck={false}
        aria-label={t("files.menu.nameLabel")}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          submit();
        }}
      />
      <div className="sidebar-worktree-form-buttons">
        <button type="button" className="sidebar-worktree-create" disabled={busy || !trimmed} onClick={submit}>
          {t("files.menu.confirm")}
        </button>
        <button type="button" className="sidebar-worktree-cancel" onClick={onCancel}>
          {t("files.menu.cancel")}
        </button>
      </div>
      {error && <div className="sidebar-worktree-error" role="alert">{error}</div>}
    </div>
  );
}
