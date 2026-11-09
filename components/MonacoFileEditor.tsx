"use client";

import { useEffect, useRef, useState } from "react";
import Editor, { loader, type BeforeMount, type OnMount } from "@monaco-editor/react";

/**
 * The file viewer's editor: VS Code's Monaco through @monaco-editor/react.
 * Loaded with next/dynamic only when a file is put into edit mode. Monaco
 * itself is its prebuilt AMD build served by this server
 * (app/api/monaco/vs/[...path], lib/monaco-assets.ts), never a CDN.
 */
const MONACO_VS_PATH = "/api/monaco/vs";

let loaderConfigured = false;
function configureLoader() {
  if (loaderConfigured) return;
  loaderConfigured = true;
  loader.config({ paths: { vs: new URL(MONACO_VS_PATH, window.location.href).href } });
}

let modelCounter = 0;

// A file opened alone has no project around it: TypeScript's semantic checks
// would mark every import as missing. Syntax errors still show.
const beforeMount: BeforeMount = (monaco) => {
  const ts = (monaco as unknown as {
    typescript?: { typescriptDefaults?: DiagnosticsTarget; javascriptDefaults?: DiagnosticsTarget };
  }).typescript;
  for (const defaults of [ts?.typescriptDefaults, ts?.javascriptDefaults]) {
    defaults?.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
  }
};
type DiagnosticsTarget = { setDiagnosticsOptions(options: { noSemanticValidation: boolean; noSyntaxValidation: boolean }): void };

export interface MonacoFileEditorProps {
  /** Names the model, so Monaco picks the language from its extension or name. */
  fileName: string;
  /** The text the editor starts from; a new revision starts it again. */
  value: string;
  revision: number;
  isDark: boolean;
  wrapLines: boolean;
  onChange: (value: string) => void;
  /** Ctrl/Cmd+S inside the editor. */
  onSave: () => void;
  loadingLabel: string;
  failedLabel: string;
}

export default function MonacoFileEditor({
  fileName,
  value,
  revision,
  isDark,
  wrapLines,
  onChange,
  onSave,
  loadingLabel,
  failedLabel,
}: MonacoFileEditorProps) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [modelId] = useState(() => ++modelCounter);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    configureLoader();
    let active = true;
    // One shared load for the page; a failure (an old browser, the route
    // missing) is shown instead of a spinner that never ends.
    loader.init().then(
      () => { if (active) setState("ready"); },
      (error: { type?: string } | undefined) => {
        if (active && error?.type !== "cancelation") setState("failed");
      },
    );
    return () => { active = false; };
  }, []);

  const handleMount: OnMount = (editor, monaco) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onSaveRef.current());
    editor.focus();
  };

  if (state !== "ready") {
    return (
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: state === "failed" ? "#f87171" : "var(--text-muted)", fontSize: 13 }}>
        {state === "failed" ? failedLabel : loadingLabel}
      </div>
    );
  }

  const fontFamily = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || undefined;

  return (
    <Editor
      key={revision}
      height="100%"
      path={`pi-web-edit:///${modelId}-${revision}/${encodeURIComponent(fileName)}`}
      defaultValue={value}
      theme={isDark ? "vs-dark" : "light"}
      beforeMount={beforeMount}
      onMount={handleMount}
      onChange={(next) => onChangeRef.current(next ?? "")}
      loading={loadingLabel}
      options={{
        automaticLayout: true,
        fontFamily,
        fontSize: 12,
        wordWrap: wrapLines ? "on" : "off",
        scrollBeyondLastLine: false,
        renderWhitespace: "selection",
        minimap: { enabled: true },
        fixedOverflowWidgets: true,
      }}
    />
  );
}
