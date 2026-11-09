"use client";

import { useCallback, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { FileExplorer, type FileExplorerHandle } from "./FileExplorer";
import { getFileIcon } from "./FileIcons";
import {
  ChangesIcon,
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  EyeIcon,
  RefreshIcon,
  SearchIcon,
  TerminalIcon,
  UploadIcon,
} from "./SidebarIcons";
import type { Tab } from "./TabBar";
import { useI18n } from "@/hooks/useI18n";
import { loadShowIgnoredFiles, saveShowIgnoredFiles } from "@/lib/sidebar-prefs";

/**
 * The file panel's workbench explorer (VS Code's Explorer view): the open
 * editors of the current project and its file tree, beside the tabs and the
 * editor. It belongs to the selected session's project: switching to a
 * session of another project swaps the tree (and AppShell swaps the tabs).
 *
 * Hot switching: the trees of the last few projects stay mounted, stacked,
 * only the current one visible, so going back shows it at once with its
 * scroll, open folders, search and changes view as they were. A hidden tree
 * keeps the refresh key it last saw and reloads only when it is shown again
 * after a refresh.
 */

type OpenFile = ComponentProps<typeof FileExplorer>["onOpenFile"];

/** How many project trees stay mounted for instant switching. */
const LIVE_TREES = 4;
const OPEN_EDITORS_FOLDED_KEY = "pi-web:workbench-open-editors-folded";
const TREE_FOLDED_KEY = "pi-web:workbench-tree-folded";

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // The fold still applies for this page.
  }
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index === -1 ? trimmed : trimmed.slice(index + 1);
}

/** The folder of a file, relative to the project when it is inside it. */
function relativeDir(filePath: string, cwd: string | null): string {
  const index = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const dir = index <= 0 ? "" : filePath.slice(0, index);
  if (!cwd) return dir;
  const root = cwd.replace(/[\\/]+$/, "");
  if (dir === root) return "";
  if (dir.startsWith(`${root}/`) || dir.startsWith(`${root}\\`)) return dir.slice(root.length + 1);
  return dir;
}

interface TreeView {
  searchOpen: boolean;
  changesOpen: boolean;
}

const DEFAULT_VIEW: TreeView = { searchOpen: false, changesOpen: false };

function WorkbenchKey({
  onClick,
  title,
  disabled,
  pressed,
  expanded,
  controls,
  done,
  children,
}: {
  onClick: () => void;
  title: string;
  disabled?: boolean;
  pressed?: boolean;
  expanded?: boolean;
  controls?: string;
  done?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={(event) => { event.stopPropagation(); onClick(); }}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-controls={controls}
      className={`workbench-key${pressed || expanded ? " is-active" : ""}${done ? " is-done" : ""}`}
    >
      {children}
    </button>
  );
}

/** One project's tree: mounted while it is among the recent ones. */
function ExplorerSlot({
  cwd,
  active,
  refreshKey,
  view,
  showHidden,
  searchInputId,
  explorerRef,
  onOpenFile,
  onAtMention,
  onAtMentions,
  onSearchOpenChange,
  onChangesCount,
  onUploadBusy,
}: {
  cwd: string;
  active: boolean;
  refreshKey: number;
  view: TreeView;
  showHidden: boolean;
  searchInputId: string;
  explorerRef: (handle: FileExplorerHandle | null) => void;
  onOpenFile: OpenFile;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (relativePaths: string[]) => void;
  onSearchOpenChange: (cwd: string, open: boolean) => void;
  onChangesCount: (cwd: string, count: number) => void;
  onUploadBusy: (cwd: string, busy: boolean) => void;
}) {
  // A hidden tree keeps the key it last saw: refreshes while it is hidden
  // reload it once, when it is shown again.
  const [seenRefreshKey, setSeenRefreshKey] = useState(refreshKey);
  useEffect(() => {
    if (active) setSeenRefreshKey(refreshKey);
  }, [active, refreshKey]);
  const handleSearchOpen = useCallback((open: boolean) => onSearchOpenChange(cwd, open), [cwd, onSearchOpenChange]);
  const handleChangesCount = useCallback((count: number) => onChangesCount(cwd, count), [cwd, onChangesCount]);
  const handleUploadBusy = useCallback((busy: boolean) => onUploadBusy(cwd, busy), [cwd, onUploadBusy]);

  return (
    <div
      className={`workbench-tree-slot${active ? " is-active" : ""}`}
      aria-hidden={!active}
      inert={!active}
      data-cwd={cwd}
    >
      <FileExplorer
        ref={explorerRef}
        cwd={cwd}
        onOpenFile={onOpenFile}
        refreshKey={active ? refreshKey : seenRefreshKey}
        onAtMention={onAtMention}
        onAtMentions={onAtMentions}
        onUploadBusyChange={handleUploadBusy}
        changesCollapsed={!view.changesOpen}
        onChangesCountChange={handleChangesCount}
        fileSearchOpen={view.searchOpen}
        onFileSearchOpenChange={handleSearchOpen}
        showHidden={showHidden}
        searchInputId={searchInputId}
      />
    </div>
  );
}

export interface WorkspaceExplorerProps {
  /** The selected session's (or fresh composer's) folder. */
  cwd: string | null;
  /** The current project's file tabs, in tab order. */
  tabs: Tab[];
  activeTabId: string | null;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onOpenFile: OpenFile;
  refreshKey: number;
  onRefresh: () => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (relativePaths: string[]) => void;
  onOpenTerminal?: (cwd: string) => void;
  /** Leads the header row (the sidebar's Show key when the panel has the screen's left edge). */
  leading?: ReactNode;
}

export function WorkspaceExplorer({
  cwd,
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onOpenFile,
  refreshKey,
  onRefresh,
  onAtMention,
  onAtMentions,
  onOpenTerminal,
  leading,
}: WorkspaceExplorerProps) {
  const { t } = useI18n();
  const idBase = useId();
  const [liveCwds, setLiveCwds] = useState<string[]>(() => cwd ? [cwd] : []);
  const [views, setViews] = useState<Record<string, TreeView>>({});
  const [changeCounts, setChangeCounts] = useState<Record<string, number>>({});
  const [uploadBusy, setUploadBusy] = useState<Record<string, boolean>>({});
  const [showHidden, setShowHidden] = useState(false);
  const [openEditorsFolded, setOpenEditorsFolded] = useState(false);
  const [treeFolded, setTreeFolded] = useState(false);
  const [refreshDone, setRefreshDone] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handlesRef = useRef(new Map<string, FileExplorerHandle>());
  const refCallbacksRef = useRef(new Map<string, (handle: FileExplorerHandle | null) => void>());
  const slotIdsRef = useRef(new Map<string, number>());

  useEffect(() => {
    setShowHidden(loadShowIgnoredFiles());
    setOpenEditorsFolded(readFlag(OPEN_EDITORS_FOLDED_KEY));
    setTreeFolded(readFlag(TREE_FOLDED_KEY));
  }, []);

  useEffect(() => () => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
  }, []);

  // The current project first; the least recent tree beyond the limit unmounts.
  useEffect(() => {
    if (!cwd) return;
    setLiveCwds((prev) => {
      if (prev[0] === cwd) return prev;
      return [cwd, ...prev.filter((item) => item !== cwd)].slice(0, LIVE_TREES);
    });
  }, [cwd]);

  const explorerRefFor = useCallback((slotCwd: string) => {
    let callback = refCallbacksRef.current.get(slotCwd);
    if (!callback) {
      callback = (handle) => {
        if (handle) handlesRef.current.set(slotCwd, handle);
        else handlesRef.current.delete(slotCwd);
      };
      refCallbacksRef.current.set(slotCwd, callback);
    }
    return callback;
  }, []);

  const updateView = useCallback((slotCwd: string, change: Partial<TreeView>) => {
    setViews((prev) => ({ ...prev, [slotCwd]: { ...(prev[slotCwd] ?? DEFAULT_VIEW), ...change } }));
  }, []);
  const handleSearchOpenChange = useCallback((slotCwd: string, open: boolean) => updateView(slotCwd, { searchOpen: open }), [updateView]);
  const handleChangesCount = useCallback((slotCwd: string, count: number) => {
    setChangeCounts((prev) => prev[slotCwd] === count ? prev : { ...prev, [slotCwd]: count });
  }, []);
  const handleUploadBusy = useCallback((slotCwd: string, busy: boolean) => {
    setUploadBusy((prev) => prev[slotCwd] === busy ? prev : { ...prev, [slotCwd]: busy });
  }, []);

  const view = (cwd && views[cwd]) || DEFAULT_VIEW;
  const changesCount = cwd ? changeCounts[cwd] ?? 0 : 0;
  const changesDisabled = !cwd || changesCount === 0;
  const searchInputId = (slotCwd: string) => {
    let n = slotIdsRef.current.get(slotCwd);
    if (n === undefined) {
      n = slotIdsRef.current.size;
      slotIdsRef.current.set(slotCwd, n);
    }
    return `${idBase}-search-${n}`;
  };
  const activeSearchId = cwd && liveCwds.includes(cwd) ? searchInputId(cwd) : undefined;

  const toggleOpenEditors = () => {
    const next = !openEditorsFolded;
    setOpenEditorsFolded(next);
    writeFlag(OPEN_EDITORS_FOLDED_KEY, next);
  };
  const setTreeFold = (next: boolean) => {
    setTreeFolded(next);
    writeFlag(TREE_FOLDED_KEY, next);
  };

  const projectName = cwd ? baseName(cwd) || cwd : t("explorer.noFolder");

  return (
    <div className="workbench-explorer" role="region" aria-label={t("explorer.title")}>
      <div className="workbench-explorer-header">
        {leading}
        <span className="workbench-explorer-title">{t("explorer.title")}</span>
      </div>

      <div className={`workbench-section workbench-open-editors${openEditorsFolded ? " is-folded" : ""}`}>
        <button
          type="button"
          className="workbench-section-header"
          aria-expanded={!openEditorsFolded}
          onClick={toggleOpenEditors}
        >
          <ChevronIcon size={12} className="workbench-chevron" />
          <span className="workbench-section-title">{t("explorer.openEditors")}</span>
          {tabs.length > 0 && <span className="workbench-section-count">{tabs.length}</span>}
        </button>
        {!openEditorsFolded && (
          <div className="workbench-open-editors-list" role="listbox" aria-label={t("explorer.openEditors")}>
            {tabs.length === 0 ? (
              <div className="workbench-empty">{t("files.noneOpen")}</div>
            ) : tabs.map((tab) => {
              const dir = relativeDir(tab.filePath, cwd);
              const selected = tab.id === activeTabId;
              return (
                <div
                  key={tab.id}
                  role="option"
                  aria-selected={selected}
                  tabIndex={0}
                  className={`workbench-open-editor${selected ? " is-active" : ""}`}
                  title={tab.filePath}
                  onClick={() => onSelectTab(tab.id)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelectTab(tab.id);
                    } else if (event.key === "Delete" || event.key === "Backspace") {
                      event.preventDefault();
                      onCloseTab(tab.id);
                    }
                  }}
                  onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return;
                    event.preventDefault();
                    onCloseTab(tab.id);
                  }}
                >
                  <button
                    type="button"
                    className="workbench-open-editor-close"
                    title={`${t("i18n.close")} ${tab.label}`}
                    aria-label={`${t("i18n.close")} ${tab.label}`}
                    onClick={(event) => { event.stopPropagation(); onCloseTab(tab.id); }}
                  >
                    <CloseIcon size={11} />
                  </button>
                  <span className="workbench-open-editor-icon">{getFileIcon(tab.label, 13)}</span>
                  <span className="workbench-open-editor-name">{tab.label}</span>
                  {dir && <span className="workbench-open-editor-dir">{dir}</span>}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className={`workbench-section workbench-tree-section${treeFolded ? " is-folded" : ""}`}>
        <div className="workbench-section-header-row">
          <button
            type="button"
            className="workbench-section-header"
            aria-expanded={!treeFolded}
            onClick={() => setTreeFold(!treeFolded)}
            title={cwd ?? undefined}
          >
            <ChevronIcon size={12} className="workbench-chevron" />
            <span className="workbench-section-title">{projectName}</span>
            {changesCount > 0 && <span className="workbench-section-count" title={t("sidebar.changedFiles", { count: changesCount })}>{changesCount}</span>}
          </button>
          <div className="workbench-keys">
            <WorkbenchKey
              onClick={() => {
                if (!cwd) return;
                if (treeFolded) setTreeFold(false);
                updateView(cwd, { searchOpen: treeFolded ? true : !view.searchOpen });
              }}
              disabled={!cwd}
              title={t("sidebar.searchFiles")}
              expanded={view.searchOpen}
              controls={activeSearchId}
            >
              <SearchIcon size={13} />
            </WorkbenchKey>
            <WorkbenchKey
              onClick={() => {
                if (!cwd) return;
                if (treeFolded) setTreeFold(false);
                updateView(cwd, { changesOpen: treeFolded ? true : !view.changesOpen });
              }}
              disabled={changesDisabled}
              title={t("sidebar.changedFiles", { count: changesCount })}
              pressed={!changesDisabled && view.changesOpen}
            >
              <ChangesIcon size={13} />
            </WorkbenchKey>
            <WorkbenchKey
              onClick={() => {
                const next = !showHidden;
                setShowHidden(next);
                saveShowIgnoredFiles(next);
              }}
              disabled={!cwd}
              title={t("sidebar.showIgnoredFiles")}
              pressed={showHidden}
            >
              <EyeIcon size={13} />
            </WorkbenchKey>
            <WorkbenchKey
              onClick={() => {
                onRefresh();
                setRefreshDone(true);
                if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
                refreshTimerRef.current = setTimeout(() => setRefreshDone(false), 2000);
              }}
              disabled={!cwd}
              title={t("sidebar.refreshExplorer")}
              done={refreshDone}
            >
              {refreshDone ? <CheckIcon size={13} /> : <RefreshIcon size={13} />}
            </WorkbenchKey>
            <WorkbenchKey
              onClick={() => {
                if (!cwd) return;
                if (treeFolded) setTreeFold(false);
                handlesRef.current.get(cwd)?.openUploadPicker();
              }}
              disabled={!cwd || Boolean(uploadBusy[cwd])}
              title={t("sidebar.uploadFilesTitle")}
            >
              <UploadIcon size={13} />
            </WorkbenchKey>
            {onOpenTerminal && (
              <WorkbenchKey
                onClick={() => { if (cwd) onOpenTerminal(cwd); }}
                disabled={!cwd}
                title={t("terminal.open")}
              >
                <TerminalIcon size={13} />
              </WorkbenchKey>
            )}
          </div>
        </div>
        {/* Folded, the trees stay mounted (hidden): unfolding keeps their state. */}
        <div className="workbench-tree-body" hidden={treeFolded}>
          {cwd ? liveCwds.map((slotCwd) => (
            <ExplorerSlot
              key={slotCwd}
              cwd={slotCwd}
              active={slotCwd === cwd}
              refreshKey={refreshKey}
              view={views[slotCwd] ?? DEFAULT_VIEW}
              showHidden={showHidden}
              searchInputId={searchInputId(slotCwd)}
              explorerRef={explorerRefFor(slotCwd)}
              onOpenFile={onOpenFile}
              onAtMention={onAtMention}
              onAtMentions={onAtMentions}
              onSearchOpenChange={handleSearchOpenChange}
              onChangesCount={handleChangesCount}
              onUploadBusy={handleUploadBusy}
            />
          )) : (
            <div className="workbench-empty">{t("explorer.noFolderHint")}</div>
          )}
        </div>
      </div>
    </div>
  );
}
