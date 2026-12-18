import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";

import type { Server } from "../api/config";
import { proxyDisplayType, urlTestDelayTone } from "../api/format";
import { useStream } from "../api/stream";
import {
  fetchSubscriptionStatus,
  formatSubClock,
  formatTrafficSummary,
  refreshSubscription,
  type OutboundDetourInfo,
  type SubscriptionProvider,
} from "../api/subscriptions";
import { useApi } from "../app/context";
import { showError } from "../app/errorStore";
import { usePendingValue } from "../app/hooks";
import { useI18n } from "../app/i18n";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { StreamStates } from "../components/StreamBanner";
import {
  AdaptiveSegmented,
  Badge,
  Button,
  Card,
  IconButton,
  MenuItem,
  Spinner,
  useContextMenu,
} from "../components/ui";
import type { Group, GroupItem } from "../gen/daemon/started_service_pb";
import styles from "./GroupsView.module.css";
import { cx } from "../lib/cx";

interface RouteHop {
  role: "transit" | "exit";
  label: string;
  server?: string;
}

function resolveLeaf(startTag: string, groupsByTag: Map<string, Group>): { path: string[]; leaf: string } {
  const path: string[] = [];
  const visited = new Set<string>();
  let current: string | undefined = startTag;
  while (current && !visited.has(current) && path.length < 6) {
    visited.add(current);
    path.push(current);
    const group = groupsByTag.get(current);
    if (!group || !group.selected) {
      break;
    }
    current = group.selected;
  }
  return { path, leaf: path[path.length - 1] ?? startTag };
}

function formatHopLabel(path: string[]): string {
  if (path.length >= 3) {
    return `${path[path.length - 2]} · ${path[path.length - 1]}`;
  }
  if (path.length === 2) {
    return path[0] === "Proxy" || path[0] === "AI" ? path[1] : `${path[0]} · ${path[1]}`;
  }
  return path[0] ?? "";
}

function resolvePacketHops(
  entryTag: string,
  groupsByTag: Map<string, Group>,
  detours: Record<string, OutboundDetourInfo>,
  depth = 0,
  visited = new Set<string>(),
): RouteHop[] {
  const { path, leaf } = resolveLeaf(entryTag, groupsByTag);
  const detourMeta = detours[leaf];
  const exitLabel = formatHopLabel(path);
  if (detourMeta?.detour && !visited.has(detourMeta.detour) && depth < 4) {
    const nextVisited = new Set(visited);
    nextVisited.add(detourMeta.detour);
    const upstream = resolvePacketHops(detourMeta.detour, groupsByTag, detours, depth + 1, nextVisited).map(
      (hop): RouteHop => ({ ...hop, role: "transit" }),
    );
    return [...upstream, { role: "exit", label: exitLabel, server: detourMeta.server }];
  }
  return [{ role: "exit", label: exitLabel, server: detourMeta?.server }];
}

function isEntryChained(
  entryTag: string,
  groupsByTag: Map<string, Group>,
  detours: Record<string, OutboundDetourInfo>,
): boolean {
  if (!groupsByTag.has(entryTag)) {
    return false;
  }
  return resolvePacketHops(entryTag, groupsByTag, detours).length > 1;
}

function HopFlow(props: { hops: RouteHop[]; isZh: boolean }) {
  const { hops, isZh } = props;
  return (
    <span className={styles.hopFlow}>
      <span className={cx(styles.hopPill, styles.hopLocal)}>{isZh ? "本机" : "Local"}</span>
      {hops.map((hop, index) => (
        <span key={`${hop.role}-${hop.label}-${index}`} className={styles.hopStep}>
          <span className={styles.hopArrow}>→</span>
          <span
            className={cx(
              styles.hopPill,
              hop.role === "transit" ? styles.hopTransit : styles.hopExit,
            )}
          >
            {hop.role === "transit"
              ? `${isZh ? "中转" : "Relay"}: ${hop.label}`
              : `${isZh ? "出口" : "Exit"}: ${hop.label}${hop.server ? ` (${hop.server})` : ""}`}
          </span>
        </span>
      ))}
    </span>
  );
}

function DirectFlow(props: { isZh: boolean }) {
  return (
    <span className={styles.hopFlow}>
      <span className={cx(styles.hopPill, styles.hopLocal)}>{props.isZh ? "本机" : "Local"}</span>
      <span className={styles.hopStep}>
        <span className={styles.hopArrow}>→</span>
        <span className={cx(styles.hopPill, styles.hopDirect)}>
          {props.isZh ? "直连 (Direct)" : "Direct"}
        </span>
      </span>
    </span>
  );
}

function ActiveRouteSummary(props: {
  mode: string;
  groupsByTag: Map<string, Group>;
  detours: Record<string, OutboundDetourInfo>;
  isZh: boolean;
}) {
  const { groupsByTag, detours, isZh } = props;
  const normalized = props.mode.toLowerCase();

  if (normalized === "direct") {
    return (
      <div className={styles.routeSummary}>
        <div className={styles.routeRow}>
          <span className={styles.routeLabel}>{isZh ? "全部流量" : "All Traffic"}</span>
          <DirectFlow isZh={isZh} />
        </div>
      </div>
    );
  }

  const aiGroup = groupsByTag.get("AI");
  const proxyGroup = groupsByTag.get("Proxy");

  if (normalized === "global") {
    const entryTag = aiGroup ? "AI" : groupsByTag.has("GLOBAL") ? "GLOBAL" : Array.from(groupsByTag.keys())[0];
    if (!entryTag) {
      return null;
    }
    const hops = resolvePacketHops(entryTag, groupsByTag, detours);
    return (
      <div className={styles.routeSummary}>
        <div className={styles.routeRow}>
          <span className={styles.routeLabel}>{isZh ? "全局流量" : "Global"}</span>
          <HopFlow hops={hops} isZh={isZh} />
        </div>
      </div>
    );
  }

  if (normalized === "rule") {
    return (
      <div className={styles.routeSummary}>
        {proxyGroup && (
          <div className={styles.routeRow}>
            <span className={styles.routeLabel}>{isZh ? "海外默认" : "Proxy"}</span>
            <HopFlow hops={resolvePacketHops("Proxy", groupsByTag, detours)} isZh={isZh} />
          </div>
        )}
        {aiGroup && (
          <div className={styles.routeRow}>
            <span className={styles.routeLabel}>{isZh ? "AI 域名" : "AI"}</span>
            <HopFlow hops={resolvePacketHops("AI", groupsByTag, detours)} isZh={isZh} />
          </div>
        )}
        <div className={styles.routeRow}>
          <span className={styles.routeLabel}>{isZh ? "国内流量" : "CN"}</span>
          <DirectFlow isZh={isZh} />
        </div>
      </div>
    );
  }

  const firstTag = Array.from(groupsByTag.keys())[0];
  if (!firstTag) {
    return null;
  }
  return (
    <div className={styles.routeSummary}>
      <div className={styles.routeRow}>
        <span className={styles.routeLabel}>{props.mode}</span>
        <HopFlow hops={resolvePacketHops(firstTag, groupsByTag, detours)} isZh={isZh} />
      </div>
    </div>
  );
}

export function GroupsView(props: { server: Server }) {
  const api = useApi();
  const { t, language } = useI18n();
  const isZh = language.toLowerCase().startsWith("zh");
  const groups = useStream(api.groups);
  const clashMode = useStream(api.clashMode);
  const [currentMode, setPendingMode] = usePendingValue(clashMode.data.currentMode);
  const modeList = clashMode.data.modeList;
  const [providers, setProviders] = useState<SubscriptionProvider[]>([]);
  const [detours, setDetours] = useState<Record<string, OutboundDetourInfo>>({});
  const [refreshingTarget, setRefreshingTarget] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSubscriptionStatus(props.server, controller.signal).then((status) => {
      if (status && !controller.signal.aborted) {
        setProviders(status.providers);
        setDetours(status.detours ?? {});
      }
    });
    return () => controller.abort();
  }, [props.server]);

  const providersByName = useMemo(
    () => new Map(providers.map((provider) => [provider.name, provider])),
    [providers],
  );

  const groupsByTag = useMemo(
    () => new Map(groups.data.groups.map((group) => [group.tag, group])),
    [groups.data.groups],
  );

  const normalizedMode = currentMode.toLowerCase();
  const aiChained = useMemo(
    () => isEntryChained("AI", groupsByTag, detours),
    [groupsByTag, detours],
  );

  const handleRefresh = async (providerName?: string) => {
    if (refreshingTarget !== null) {
      return;
    }
    const target = providerName ?? "__all__";
    setRefreshingTarget(target);
    try {
      const res = await refreshSubscription(props.server, providerName);
      if (Array.isArray(res.providers)) {
        setProviders(res.providers);
        if (!providerName) {
          const failed = res.providers.filter((p) => p.lastError);
          if (failed.length > 0) {
            showError(failed.map((p) => `${p.name}: ${p.lastError}`).join("; "));
          }
        }
      }
      if (res.detours) {
        setDetours(res.detours);
      }
      api.reconnectNow();
    } catch (error) {
      showError(error);
    } finally {
      setRefreshingTarget(null);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title={t("Groups")}
        actions={
          providers.length > 0 ? (
            <Button
              size="small"
              disabled={refreshingTarget !== null}
              onClick={() => void handleRefresh()}
            >
              {refreshingTarget === "__all__" ? <Spinner /> : <Icon name="sync" size={16} />}
              {isZh ? "全部更新" : "Update All"}
            </Button>
          ) : undefined
        }
      />
      <StreamStates
        snapshot={groups}
        loaded={groups.data.loaded}
        empty={groups.data.groups.length === 0}
        emptyIcon="folder"
        emptyMessage={t("Empty groups")}
      />
      {modeList.length > 1 && (
        <div className={styles.modeCard}>
          <Card icon="route" title={t("Mode")}>
            <AdaptiveSegmented
              options={modeList.map((mode) => ({ value: mode, label: mode }))}
              value={currentMode}
              onChange={(mode) => {
                setPendingMode(mode);
                api.setClashMode(mode).catch((error: unknown) => {
                  setPendingMode(null);
                  showError(error);
                });
              }}
            />
            {groups.data.groups.length > 0 && (
              <ActiveRouteSummary
                mode={currentMode}
                groupsByTag={groupsByTag}
                detours={detours}
                isZh={isZh}
              />
            )}
          </Card>
        </div>
      )}
      {groups.data.groups.map((group) => {
        const provider = providersByName.get(group.tag);
        const roleBadge =
          normalizedMode === "global" && group.tag === "AI"
            ? { label: isZh ? "全局出口" : "Global Exit", tone: "good" as const }
            : normalizedMode === "global" && group.tag === "Proxy" && aiChained
              ? { label: isZh ? "链式前置" : "Chain Relay", tone: "info" as const }
              : normalizedMode === "rule" && group.tag === "Proxy"
                ? {
                    label: aiChained
                      ? isZh
                        ? "海外出口 · 链式前置"
                        : "Rule Exit · Relay"
                      : isZh
                        ? "海外出口"
                        : "Rule Exit",
                    tone: "good" as const,
                  }
                : normalizedMode === "rule" && group.tag === "AI"
                  ? { label: isZh ? "AI 出口" : "AI Exit", tone: "info" as const }
                  : null;
        return (
          <GroupCard
            key={group.tag}
            group={group}
            roleBadge={roleBadge}
            detours={detours}
            provider={provider}
            refreshing={refreshingTarget === group.tag || (refreshingTarget === "__all__" && provider !== undefined)}
            refreshDisabled={refreshingTarget !== null}
            onRefresh={provider ? () => void handleRefresh(group.tag) : undefined}
          />
        );
      })}
    </div>
  );
}

function GroupCard(props: {
  group: Group;
  roleBadge?: { label: string; tone: "good" | "info" } | null;
  detours: Record<string, OutboundDetourInfo>;
  provider?: SubscriptionProvider;
  refreshing?: boolean;
  refreshDisabled?: boolean;
  onRefresh?: () => void;
}) {
  const api = useApi();
  const { t, language } = useI18n();
  const isZh = language.toLowerCase().startsWith("zh");
  const group = props.group;
  const provider = props.provider;
  const subClock = formatSubClock(provider?.updatedAt);
  const subTraffic = formatTrafficSummary(provider?.userinfo, isZh);
  const [testing, setTesting] = useState(false);
  const testingBaseline = useRef<string | null>(null);
  const testingStartedAt = useRef<number>(0);
  const testSignature = useMemo(
    () => group.items.map((item) => `${item.tag}:${item.urlTestTime}:${item.urlTestDelay}`).join("|"),
    [group.items],
  );
  const [expanded, setExpandOverride] = usePendingValue(group.isExpand);
  const [selected, setPendingSelection] = usePendingValue(group.selected);
  const itemsPanel = useRef<HTMLDivElement>(null);
  const [itemsMounted, setItemsMounted] = useState(expanded);
  if (expanded && !itemsMounted) {
    setItemsMounted(true);
  }

  useEffect(() => {
    if (!testing) {
      return;
    }
    const elapsed = Date.now() - testingStartedAt.current;
    if (testingBaseline.current !== null && testSignature !== testingBaseline.current) {
      const remaining = Math.max(0, 450 - elapsed);
      const timer = window.setTimeout(() => {
        testingBaseline.current = null;
        setTesting(false);
      }, remaining);
      return () => window.clearTimeout(timer);
    }
    const maxWaitMs = group.items.length > 30 ? 30000 : 15000;
    const remainingMax = Math.max(0, maxWaitMs - elapsed);
    const timeout = window.setTimeout(() => {
      testingBaseline.current = null;
      setTesting(false);
    }, remainingMax);
    return () => window.clearTimeout(timeout);
  }, [testing, testSignature, group.items.length]);

  useLayoutEffect(() => {
    if (expanded || !itemsMounted || !itemsPanel.current) {
      return;
    }
    let cancelled = false;
    const transitions = itemsPanel.current.getAnimations();
    void Promise.allSettled(transitions.map((transition) => transition.finished)).then(() => {
      if (!cancelled) {
        setItemsMounted(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [expanded, itemsMounted]);

  const toggleExpand = () => {
    const next = !expanded;
    setExpandOverride(next);
    api.setGroupExpand(group.tag, next).catch(() => setExpandOverride(null));
  };

  const runURLTest = (event: ReactMouseEvent) => {
    event.stopPropagation();
    if (testing) {
      return;
    }
    testingBaseline.current = testSignature;
    testingStartedAt.current = Date.now();
    setTesting(true);
    api.urlTest(group.tag).catch((error: unknown) => {
      testingBaseline.current = null;
      setTesting(false);
      showError(error);
    });
  };

  const selectItem = (item: GroupItem) => {
    if (!group.selectable || item.tag === selected) {
      return;
    }
    setPendingSelection(item.tag);
    api.selectOutbound(group.tag, item.tag).catch((error: unknown) => {
      setPendingSelection(null);
      showError(error);
    });
  };

  return (
    <div className={cx(styles.groupCard, itemsMounted && styles.expanded)}>
      <Card
        title={
          <span className={styles.groupTitle}>
            <span>{group.tag}</span>
            {props.roleBadge && <Badge tone={props.roleBadge.tone}>{props.roleBadge.label}</Badge>}
            {testing && <Badge tone="info">{isZh ? "测速中..." : "Testing..."}</Badge>}
            <span className={styles.groupType}>{proxyDisplayType(group.type)}</span>
            {provider && (subClock || subTraffic) && (
              <span className={styles.subMeta}>
                {[subClock ? (isZh ? `更新 ${subClock}` : `upd ${subClock}`) : "", subTraffic ?? ""]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
          </span>
        }
        actions={
          <>
            {selected && (
              <span className={styles.selectedNode} title={selected}>
                {selected}
              </span>
            )}
            <Badge>{group.items.length}</Badge>
            {provider && (
              <IconButton
                className={styles.groupTest}
                title={isZh ? `更新 ${group.tag} 订阅` : `Update ${group.tag} subscription`}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onRefresh?.();
                }}
                disabled={props.refreshDisabled}
              >
                {props.refreshing ? <Spinner /> : <Icon name="sync" />}
              </IconButton>
            )}
            <IconButton
              className={styles.groupTest}
              title={t("URL test")}
              onClick={runURLTest}
              disabled={testing}
            >
              {testing ? <Spinner /> : <Icon name="speed" />}
            </IconButton>
            <IconButton
              className={styles.groupToggle}
              title={expanded ? t("Collapse") : t("Expand")}
              aria-expanded={expanded}
              onClick={toggleExpand}
            >
              <Icon name="expand_more" />
            </IconButton>
          </>
        }
      >
        <div className={styles.groupPanel} inert={expanded}>
          <button
            type="button"
            className={styles.groupDots}
            aria-label={t("Expand")}
            onClick={toggleExpand}
          >
            {group.items.map((item) => {
              const tone = item.urlTestDelay > 0 ? urlTestDelayTone(item.urlTestDelay) : "";
              return (
                <span
                  key={item.tag}
                  className={cx(styles.groupDot, styles[tone], item.tag === selected && styles.selected)}
                  title={`${item.tag}${item.urlTestDelay > 0 ? ` (${item.urlTestDelay}ms)` : ""}`}
                />
              );
            })}
          </button>
        </div>
        <div ref={itemsPanel} className={styles.groupPanel} inert={!expanded}>
          <div className={styles.groupItems}>
            {itemsMounted && group.items.map((item) => (
              <GroupItemCard
                key={item.tag}
                item={item}
                detourInfo={props.detours[item.tag]}
                selected={item.tag === selected}
                onSelect={() => selectItem(item)}
              />
            ))}
          </div>
        </div>
      </Card>
    </div>
  );
}

function GroupItemCard(props: {
  item: GroupItem;
  detourInfo?: OutboundDetourInfo;
  selected: boolean;
  onSelect: () => void;
}) {
  const api = useApi();
  const { t, language } = useI18n();
  const isZh = language.toLowerCase().startsWith("zh");
  const item = props.item;
  const detourInfo = props.detourInfo;
  const [testing, setTesting] = useState(false);
  const testingBaseline = useRef<string | null>(null);
  const testingStartedAt = useRef<number>(0);
  const itemTestSig = `${item.urlTestTime}:${item.urlTestDelay}`;

  useEffect(() => {
    if (!testing) {
      return;
    }
    const elapsed = Date.now() - testingStartedAt.current;
    if (testingBaseline.current !== null && itemTestSig !== testingBaseline.current) {
      const remaining = Math.max(0, 450 - elapsed);
      const timer = window.setTimeout(() => {
        testingBaseline.current = null;
        setTesting(false);
      }, remaining);
      return () => window.clearTimeout(timer);
    }
    const remainingMax = Math.max(0, 10000 - elapsed);
    const timeout = window.setTimeout(() => {
      testingBaseline.current = null;
      setTesting(false);
    }, remainingMax);
    return () => window.clearTimeout(timeout);
  }, [testing, itemTestSig]);

  const runItemURLTest = () => {
    if (testing) {
      return;
    }
    testingBaseline.current = itemTestSig;
    testingStartedAt.current = Date.now();
    setTesting(true);
    api.urlTest(item.tag).catch((error: unknown) => {
      testingBaseline.current = null;
      setTesting(false);
      showError(error);
    });
  };

  const tooltip = detourInfo
    ? `${item.tag} (${isZh ? "链式经" : "via"} ${detourInfo.detour}${detourInfo.server ? ` · ${detourInfo.server}` : ""})`
    : item.tag;
  const menu = useContextMenu(
    <>
      <div className={styles.itemMenuTag}>{item.tag}</div>
      <MenuItem icon="speed" onSelect={runItemURLTest}>
        {t("URL test")}
      </MenuItem>
    </>,
  );

  return (
    <>
      <button
        type="button"
        className={cx(styles.groupItem, props.selected && styles.selected)}
        title={tooltip}
        onClick={props.onSelect}
        {...menu.triggerProps}
      >
        <span className={styles.itemTag}>{item.tag}</span>
        {detourInfo && (
          <span className={styles.itemChain}>
            {isZh ? `链式 · 经 ${detourInfo.detour}` : `Chain via ${detourInfo.detour}`}
            {detourInfo.server ? ` · ${detourInfo.server}` : ""}
          </span>
        )}
        <span className={styles.itemMeta}>
          <span>{proxyDisplayType(item.type)}</span>
          {testing ? (
            <Spinner />
          ) : (
            item.urlTestDelay > 0 && (
              <span className={cx(styles.delayText, styles[urlTestDelayTone(item.urlTestDelay)])}>
                {item.urlTestDelay}ms
              </span>
            )
          )}
        </span>
      </button>
      {menu.element}
    </>
  );
}
