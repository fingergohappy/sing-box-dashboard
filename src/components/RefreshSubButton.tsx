import { useState } from "react";

import { serverConnectUrl, type Server } from "../api/config";
import { useI18n } from "../app/i18n";
import { cx } from "../lib/cx";
import { Icon } from "./Icon";
import { Spinner } from "./ui";
import styles from "./RefreshSubButton.module.css";

interface RefreshResponse {
  ok?: boolean;
  updatedAt?: string;
  totalNodes?: number;
  groups?: Record<string, number>;
  error?: string;
}

type RefreshState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; nodes: number; time: string }
  | { kind: "error"; message: string };

function buildRefreshUrl(serverUrl: string): string | null {
  try {
    const connectUrl = serverConnectUrl(serverUrl);
    if (!connectUrl) {
      return null;
    }
    const url = new URL(connectUrl);
    url.port = "9095";
    url.pathname = "/refresh";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function formatClock(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function RefreshSubButton(props: {
  server: Server;
  onRefreshed?: () => void;
}) {
  const { language } = useI18n();
  const isZh = language.toLowerCase().startsWith("zh");
  const [state, setState] = useState<RefreshState>({ kind: "idle" });

  const handleClick = async () => {
    if (state.kind === "loading") {
      return;
    }
    const targetUrl = buildRefreshUrl(props.server.url);
    if (!targetUrl) {
      setState({
        kind: "error",
        message: isZh ? "无效的服务器地址" : "Invalid server URL",
      });
      return;
    }

    setState({ kind: "loading" });
    try {
      const headers: Record<string, string> = {};
      if (props.server.secret) {
        headers.Authorization = `Bearer ${props.server.secret}`;
      }
      const res = await fetch(targetUrl, {
        method: "POST",
        headers,
      });
      let data: RefreshResponse = {};
      try {
        data = (await res.json()) as RefreshResponse;
      } catch {
        // Ignore non-JSON body and fall back to status text.
      }
      if (!res.ok || data.ok !== true) {
        const msg =
          data.error ||
          (res.status === 401
            ? isZh
              ? "密钥校验失败 (401)"
              : "Unauthorized (401)"
            : `HTTP ${res.status}`);
        setState({ kind: "error", message: msg });
        return;
      }
      setState({
        kind: "success",
        nodes: typeof data.totalNodes === "number" ? data.totalNodes : 0,
        time: formatClock(data.updatedAt),
      });
      props.onRefreshed?.();
    } catch (err) {
      const message =
        err instanceof TypeError
          ? isZh
            ? "刷新服务未连接 (:9095)"
            : "Refresh helper offline (:9095)"
          : err instanceof Error
            ? err.message
            : String(err);
      setState({ kind: "error", message });
    }
  };

  const label =
    state.kind === "loading"
      ? isZh
        ? "更新中..."
        : "Updating..."
      : isZh
        ? "更新订阅"
        : "Update Subs";

  return (
    <div className={styles.wrap}>
      <button
        type="button"
        className={styles.button}
        disabled={state.kind === "loading"}
        onClick={handleClick}
      >
        {state.kind === "loading" ? (
          <Spinner />
        ) : (
          <Icon name="sync" size={18} />
        )}
        <span>{label}</span>
      </button>
      {state.kind === "success" && (
        <div className={cx(styles.status, styles.statusSuccess)} role="status">
          {isZh
            ? `✓ ${state.nodes} 节点 · ${state.time}`
            : `✓ ${state.nodes} nodes · ${state.time}`}
        </div>
      )}
      {state.kind === "error" && (
        <div className={cx(styles.status, styles.statusError)} role="alert">
          {state.message}
        </div>
      )}
    </div>
  );
}
