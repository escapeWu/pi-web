"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useLiveServers } from "@/hooks/useLiveServers";
import { copyText } from "@/lib/clipboard";
import { formatShortRelativeTime } from "@/lib/i18n/format";
import { absoluteLiveUrl, liveServerLabel } from "@/lib/live-display";
import { SidebarMenu, type SidebarMenuAnchor, type SidebarMenuItem } from "./SidebarMenu";
import { CheckIcon, CloseIcon, CopyIcon, OpenInNewTabIcon } from "./SidebarIcons";

const COPIED_MS = 1500;
const MENU_WIDTH = 340;

interface LiveServersButtonProps {
  /** A phone: the chip shows only its count and the list opens as a bottom sheet. */
  mobile: boolean;
  /** Takes the free space of the top bar to its left (nothing else there does). */
  pushRight?: boolean;
  /** Told when the chip appears or goes away, so a neighbour that pushed right can stop. */
  onShownChange?: (shown: boolean) => void;
}

/**
 * The top bar's list of Go Live servers that are running. A preview stays
 * reachable (and, through Pi Web's share link, reachable from outside) until it
 * is stopped, so the list is global and always in view while any runs: stopping
 * one must not depend on remembering which file's toolbar started it. Nothing
 * is shown, and no space taken, while none runs.
 */
export function LiveServersButton({ mobile, pushRight = false, onShownChange }: LiveServersButtonProps) {
  const { t, locale } = useI18n();
  const { servers, now, stopServer, stopAll } = useLiveServers();
  const [anchor, setAnchor] = useState<SidebarMenuAnchor | null>(null);
  const [open, setOpen] = useState(false);
  // The button the menu opened from: focus goes back to it on close.
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [copiedRoot, setCopiedRoot] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = servers.length > 0;

  useEffect(() => {
    onShownChange?.(shown);
  }, [shown, onShownChange]);

  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);

  useEffect(() => () => {
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
  }, []);

  if (!shown) return null;

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    setOpener(buttonRef.current);
    setAnchor(rect ? { kind: "rect", rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }, align: "end" } : null);
    setOpen(true);
  };

  const copyLink = (root: string, address: string) => {
    copyText(address).then(() => {
      setCopiedRoot(root);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopiedRoot(null), COPIED_MS);
    }, () => {});
  };

  const items: SidebarMenuItem[] = [{ type: "header", id: "note", label: t("live.menuNote") }];
  servers.forEach((server, index) => {
    const address = absoluteLiveUrl(server.url, window.location.origin);
    const copied = copiedRoot === server.root;
    const age = formatShortRelativeTime(new Date(server.startedAt), locale, new Date(now));
    // formatShortRelativeTime counts elapsed time: a span of `remaining` ms that ends now.
    const remaining = Math.max(0, server.expiresAt - now);
    if (index > 0) items.push({ type: "separator", id: `separator:${server.root}` });
    items.push({
      type: "item",
      id: `open:${server.root}`,
      label: liveServerLabel(server.root, server.entry),
      path: true,
      icon: <OpenInNewTabIcon size={13} />,
      note: age,
      title: `${t("live.open")} · ${address}`,
      onSelect: () => { window.open(address, "_blank", "noopener"); },
      secondary: {
        label: copied ? t("live.copied") : t("live.copyLink"),
        icon: copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />,
        onSelect: (event) => {
          event.keepOpen();
          copyLink(server.root, address);
        },
      },
    }, {
      type: "item",
      id: `stop:${server.root}`,
      label: t("live.stop"),
      icon: <CloseIcon size={13} />,
      danger: true,
      title: t("live.stopTitle", { remaining: formatShortRelativeTime(new Date(now - remaining), locale, new Date(now)) }),
      onSelect: (event) => {
        event.keepOpen();
        void stopServer(server.root);
      },
    });
  });
  if (servers.length > 1) {
    items.push({ type: "separator", id: "separator:all" }, {
      type: "item",
      id: "stop-all",
      label: t("live.stopAll"),
      icon: <CloseIcon size={13} />,
      danger: true,
      onSelect: () => { void stopAll(); },
    });
  }

  const label = t("live.chipTitle", { count: servers.length });
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-live-servers={servers.length}
        style={{
          marginLeft: pushRight ? "auto" : 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          height: "100%",
          padding: mobile ? "0 8px" : "0 12px",
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          borderLeft: "1px solid var(--border)",
          // The same amber as the project-trust warning: something is open that the user may forget.
          color: "#d97706",
          cursor: "pointer",
          flexShrink: 0,
          fontSize: 11,
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
        }}
      >
        <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: "50%", background: "currentColor", flexShrink: 0 }} />
        <span>{mobile ? servers.length : `${t("live.chip")} ${servers.length}`}</span>
      </button>
      <SidebarMenu
        open={open}
        anchor={anchor}
        sheet={mobile}
        ariaLabel={t("live.menuLabel")}
        title={t("live.menuLabel")}
        items={items}
        cancelLabel={t("chat.close")}
        width={MENU_WIDTH}
        returnFocusTo={opener}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
