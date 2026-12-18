import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { Server } from "../api/config";
import { proxyDisplayType, urlTestDelayTone } from "../api/format";
import { useStream } from "../api/stream";
import {
  fetchSubscriptionStatus,
  formatSubClock,
  formatTrafficSummary,
  refreshSubscription,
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

function resolveGroupChain(startTag: string, groupsByTag: Map<string, Group>): string[] {
  const chain: string[] = [];
  const visited = new Set<string>();
  let current: string | undefined = startTag;
  while (current && !visited.has(current) && chain.length < 6) {
    visited.add(current);
    chain.push(current);
    const group = groupsByTag.get(current);
    if (!group || !group.selected) {
      break;
    }
    current = group.selected;
  }
  return chain;
}

function ActiveRouteSummary(props: {
  mode: string;
  groupsByTag: Map<string, Group>;
  isZh: boolean;
}) {
  const { groupsByTag, isZh } = props;
  const normalized = props.mode.toLowerCase();

  if (normalized === "direct") {
    return (
      <div className={styles.routeSummary}>
        <div className={styles.routeRow}>
          <span className={styles.routeLabel}>{isZh ? "全部流量" : "All Traffic"}</span>
          <span className={styles.routeChain}>{isZh ? "直连 (Direct)" : "Direct"}</span>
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
    const primaryChain = resolveGroupChain(entryTag, groupsByTag);
    const aiSelected = primaryChain[1];
    const showDetour =
      aiGroup !== undefined &&
      proxyGroup !== undefined &&
      aiSelected !== undefined &&
      aiSelected !== "Proxy" &&
      !groupsByTag.has(aiSelected);
    const detourChain = showDetour ? resolveGroupChain("Proxy", groupsByTag) : [];

    return (
      <div className={styles.routeSummary}>
        <div className={styles.routeRow}>
          <span className={styles.routeLabel}>{isZh ? "全局出口" : "Global"}</span>
          <span className={styles.routeChain}>{primaryChain.join(" → ")}</span>
        </div>
        {detourChain.length > 0 && (
          <div className={styles.routeRow}>
            <span className={styles.routeLabel}>{isZh ? "链式前置" : "Detour"}</span>
            <span className={styles.routeChain}>{detourChain.join(" → ")}</span>
          </div>
        )}
      </div>
    );
  }

  if (normalized === "rule") {
    const proxyChain = proxyGroup ? resolveGroupChain("Proxy", groupsByTag) : [];
    const aiChain = aiGroup ? resolveGroupChain("AI", groupsByTag) : [];
    return (
      <div className={styles.routeSummary}>
        {proxyChain.length > 0 && (
          <div className={styles.routeRow}>
            <span className={styles.routeLabel}>{isZh ? "海外默认" : "Proxy"}</span>
            <span className={styles.routeChain}>{proxyChain.join(" → ")}</span>
          </div>
        )}
        {aiChain.length > 0 && (
          <div className={styles.routeRow}>
            <span className={styles.routeLabel}>{isZh ? "AI 域名" : "AI"}</span>
            <span className={styles.routeChain}>{aiChain.join(" → ")}</span>
          </div>
        )}
        <div className={styles.routeRow}>
          <span className={styles.routeLabel}>{isZh ? "国内直连" : "CN"}</span>
          <span className={styles.routeChain}>{isZh ? "直连 (Direct)" : "Direct"}</span>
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
        <span className={styles.routeChain}>{resolveGroupChain(firstTag, groupsByTag).join(" → ")}</span>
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
  const [refreshingTarget, setRefreshingTarget] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSubscriptionStatus(props.server, controller.signal).then((status) => {
      if (status && !controller.signal.aborted) {
        setProviders(status.providers);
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
            ? { label: isZh ? "全局生效" : "Global Active", tone: "good" as const }
            : normalizedMode === "rule" && group.tag === "Proxy"
              ? { label: isZh ? "海外默认" : "Rule Default", tone: "good" as const }
              : normalizedMode === "rule" && group.tag === "AI"
                ? { label: isZh ? "AI 分流" : "AI Rule", tone: "info" as const }
                : null;
        return (
          <GroupCard
            key={group.tag}
            group={group}
            roleBadge={roleBadge}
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
  const [expanded, setExpandOverride] = usePendingValue(group.isExpand);
  const [selected, setPendingSelection] = usePendingValue(group.selected);
  const itemsPanel = useRef<HTMLDivElement>(null);
  const [itemsMounted, setItemsMounted] = useState(expanded);
  if (expanded && !itemsMounted) {
    setItemsMounted(true);
  }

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

  const runURLTest = () => {
    setTesting(true);
    api
      .urlTest(group.tag)
      .catch(showError)
      .finally(() => setTesting(false));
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

function GroupItemCard(props: { item: GroupItem; selected: boolean; onSelect: () => void }) {
  const api = useApi();
  const { t } = useI18n();
  const item = props.item;
  const menu = useContextMenu(
    <>
      <div className={styles.itemMenuTag}>{item.tag}</div>
      <MenuItem icon="speed" onSelect={() => api.urlTest(item.tag).catch(showError)}>
        {t("URL test")}
      </MenuItem>
    </>,
  );

  return (
    <>
      <button
        type="button"
        className={cx(styles.groupItem, props.selected && styles.selected)}
        title={item.tag}
        onClick={props.onSelect}
        {...menu.triggerProps}
      >
        <span className={styles.itemTag}>{item.tag}</span>
        <span className={styles.itemMeta}>
          <span>{proxyDisplayType(item.type)}</span>
          {item.urlTestDelay > 0 && (
            <span className={cx(styles.delayText, styles[urlTestDelayTone(item.urlTestDelay)])}>
              {item.urlTestDelay}ms
            </span>
          )}
        </span>
      </button>
      {menu.element}
    </>
  );
}
