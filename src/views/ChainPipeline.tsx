import { useEffect, useMemo, useRef, useState } from "react";

import { proxyDisplayType, urlTestDelayTone } from "../api/format";
import {
  formatSubClock,
  formatTrafficSummary,
  getTrafficUsage,
  type CustomGroupInfo,
  type OutboundDetourInfo,
  type StaticNodeInfo,
  type SubscriptionProvider,
} from "../api/subscriptions";
import { useApi } from "../app/context";
import { showError } from "../app/errorStore";
import { Icon } from "../components/Icon";
import { Badge, Button, Dialog, IconButton, Spinner } from "../components/ui";
import type { Group, GroupItem } from "../gen/daemon/started_service_pb";
import { cx } from "../lib/cx";
import styles from "./ChainPipeline.module.css";

interface PickerTabDef {
  id: string;
  label: string;
  kind: "static" | "airport" | "custom";
  count: number;
}

function LocateIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="7" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

type ResolveLeafFn = (
  startTag: string,
  groupsByTag: Map<string, Group>,
) => { path: string[]; leaf: string };

type ChainPickerState =
  | { mode: "replace"; idx: number }
  | { mode: "insert"; insertIndex: number };

function ChainPreviewBar(props: {
  hops: string[];
  pickerState: ChainPickerState;
  isZh: boolean;
}) {
  const { hops, pickerState, isZh } = props;

  type PreviewSlot = {
    key: string;
    label: string;
    active?: boolean;
  };

  const slots: PreviewSlot[] = [];
  if (pickerState.mode === "insert") {
    for (let i = 0; i <= hops.length; i += 1) {
      if (i === pickerState.insertIndex) {
        slots.push({
          key: `ins-${i}`,
          label: isZh ? "插在这里" : "Insert Here",
          active: true,
        });
      }
      if (i < hops.length) {
        slots.push({ key: `hop-${i}-${hops[i]}`, label: hops[i] });
      }
    }
  } else {
    hops.forEach((hop, idx) => {
      slots.push({
        key: `hop-${idx}-${hop}`,
        label: idx === pickerState.idx ? (isZh ? `替换 · ${hop}` : `Replace · ${hop}`) : hop,
        active: idx === pickerState.idx,
      });
    });
  }

  return (
    <div className={styles.previewBar} aria-label={isZh ? "链路预览" : "Chain preview"}>
      <span className={styles.previewEndpoint}>{isZh ? "本机" : "Local"}</span>
      {slots.map((slot) => (
        <span key={slot.key} className={styles.previewSegment}>
          <span className={styles.previewArrow} aria-hidden="true">
            →
          </span>
          <span className={cx(styles.previewChip, slot.active && styles.previewChipActive)}>
            {slot.label}
          </span>
        </span>
      ))}
      <span className={styles.previewArrow} aria-hidden="true">
        →
      </span>
      <span className={cx(styles.previewEndpoint, styles.previewExit)}>EXIT</span>
    </div>
  );
}

function NodePickerDialog(props: {
  title: string;
  selectedTag?: string;
  hops?: string[];
  pickerState?: ChainPickerState;
  usedHopIndexByTag: Map<string, number>;
  airports: string[];
  customGroups: CustomGroupInfo[];
  staticNodes: StaticNodeInfo[];
  groupsByTag: Map<string, Group>;
  providersByName: Map<string, SubscriptionProvider>;
  resolveLeaf: ResolveLeafFn;
  airportsOnly?: boolean;
  isZh: boolean;
  onSelect: (tag: string) => void;
  onClose: () => void;
  onOpenStaticManager?: () => void;
  onOpenCreateGroup?: () => void;
}) {
  const {
    title,
    selectedTag,
    hops,
    pickerState,
    usedHopIndexByTag,
    airports,
    customGroups,
    staticNodes,
    groupsByTag,
    providersByName,
    resolveLeaf,
    airportsOnly,
    isZh,
    onSelect,
    onClose,
  } = props;
  const api = useApi();

  const staticNodeMap = useMemo(
    () => new Map(staticNodes.map((n) => [n.tag, n])),
    [staticNodes],
  );

  const pickerTabs = useMemo<PickerTabDef[]>(() => {
    const tabs: PickerTabDef[] = [];
    if (!airportsOnly && staticNodes.length > 0) {
      tabs.push({
        id: "StaticIP",
        label: isZh ? "静态 IP" : "Static IP",
        kind: "static",
        count: staticNodes.length,
      });
    }
    for (const tag of airports) {
      const grp = groupsByTag.get(tag);
      const prov = providersByName.get(tag);
      tabs.push({
        id: tag,
        label: tag,
        kind: "airport",
        count: grp?.items.length ?? prov?.nodes ?? 0,
      });
    }
    for (const cg of customGroups) {
      const grp = groupsByTag.get(cg.name);
      tabs.push({
        id: cg.name,
        label: cg.name,
        kind: "custom",
        count: grp?.items.length ?? cg.nodes,
      });
    }
    return tabs;
  }, [airportsOnly, staticNodes.length, airports, customGroups, groupsByTag, providersByName, isZh]);

  const initialTabId = useMemo(() => {
    if (selectedTag) {
      if (!airportsOnly && staticNodeMap.has(selectedTag)) {
        return "StaticIP";
      }
      if (pickerTabs.some((t) => t.id === selectedTag)) {
        return selectedTag;
      }
    }
    return pickerTabs[0]?.id ?? "";
  }, [selectedTag, airportsOnly, staticNodeMap, pickerTabs]);

  const [activeTabId, setActiveTabId] = useState(initialTabId);
  const resolvedTabId = pickerTabs.some((t) => t.id === activeTabId)
    ? activeTabId
    : pickerTabs[0]?.id ?? "";
  const activeTabDef = pickerTabs.find((t) => t.id === resolvedTabId) ?? null;

  const [query, setQuery] = useState("");
  const [sortFastest, setSortFastest] = useState(false);
  const [testingNodes, setTestingNodes] = useState<Set<string>>(() => new Set());
  const [freshNodes, setFreshNodes] = useState<Set<string>>(() => new Set());
  const [testProgress, setTestProgress] = useState<{ done: number; total: number } | null>(null);
  const [locatedTag, setLocatedTag] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const runTokenRef = useRef(0);
  const latestSigsRef = useRef<Map<string, string>>(new Map());
  const waitersRef = useRef<Map<string, Set<() => void>>>(new Map());
  const nodeElMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const locateTimerRef = useRef<number | null>(null);

  const activeGroup = resolvedTabId ? groupsByTag.get(resolvedTabId) ?? null : null;
  const activeProvider = activeTabDef?.kind === "airport" ? providersByName.get(resolvedTabId) : undefined;
  const activeCustomMeta = activeTabDef?.kind === "custom"
    ? customGroups.find((cg) => cg.name === resolvedTabId)
    : undefined;

  const cancelRunningTests = () => {
    runTokenRef.current += 1;
    for (const set of waitersRef.current.values()) {
      for (const fn of set) {
        fn();
      }
    }
    waitersRef.current.clear();
    setTestingNodes(new Set());
    setTestProgress(null);
  };

  useEffect(() => {
    mountedRef.current = true;
    const waiters = waitersRef.current;
    return () => {
      mountedRef.current = false;
      runTokenRef.current += 1;
      for (const set of waiters.values()) {
        for (const fn of set) {
          fn();
        }
      }
      waiters.clear();
      if (locateTimerRef.current !== null) {
        window.clearTimeout(locateTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const map = latestSigsRef.current;
    const items = activeGroup?.items ?? [];
    for (const item of items) {
      const nextSig = `${item.urlTestTime}:${item.urlTestDelay}`;
      const prevSig = map.get(item.tag);
      map.set(item.tag, nextSig);
      if (prevSig !== undefined && prevSig !== nextSig) {
        const set = waitersRef.current.get(item.tag);
        if (set && set.size > 0) {
          waitersRef.current.delete(item.tag);
          for (const fn of set) {
            fn();
          }
        }
      }
    }
  }, [activeGroup?.items]);

  const waitForNodeUpdate = (
    tag: string,
    baseline: string,
    timeoutMs: number,
    token: number,
  ): Promise<void> =>
    new Promise((resolve) => {
      const started = Date.now();
      let settled = false;
      let minTimer: number | null = null;
      let maxTimer: number | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (minTimer !== null) window.clearTimeout(minTimer);
        if (maxTimer !== null) window.clearTimeout(maxTimer);
        const set = waitersRef.current.get(tag);
        if (set) {
          set.delete(onChanged);
          if (set.size === 0) {
            waitersRef.current.delete(tag);
          }
        }
        resolve();
      };

      const onChanged = () => {
        if (runTokenRef.current !== token) {
          finish();
          return;
        }
        const elapsed = Date.now() - started;
        const remaining = Math.max(0, 260 - elapsed);
        if (remaining === 0) {
          finish();
        } else if (minTimer === null) {
          minTimer = window.setTimeout(finish, remaining);
        }
      };

      if (latestSigsRef.current.get(tag) !== baseline) {
        onChanged();
        return;
      }

      let set = waitersRef.current.get(tag);
      if (!set) {
        set = new Set();
        waitersRef.current.set(tag, set);
      }
      set.add(onChanged);
      maxTimer = window.setTimeout(finish, timeoutMs);
    });

  const markNodeFinished = (tag: string, token: number, updateProgress: boolean) => {
    if (!mountedRef.current || runTokenRef.current !== token) {
      return;
    }
    setTestingNodes((prev) => {
      if (!prev.has(tag)) return prev;
      const next = new Set(prev);
      next.delete(tag);
      return next;
    });
    if (updateProgress) {
      setTestProgress((prev) => (prev ? { ...prev, done: Math.min(prev.total, prev.done + 1) } : null));
    }
    setFreshNodes((prev) => {
      const next = new Set(prev);
      next.add(tag);
      return next;
    });
    window.setTimeout(() => {
      if (!mountedRef.current) return;
      setFreshNodes((prev) => {
        if (!prev.has(tag)) return prev;
        const next = new Set(prev);
        next.delete(tag);
        return next;
      });
    }, 750);
  };

  const staticGroupItems = useMemo(() => {
    const map = new Map<string, GroupItem>();
    const group = groupsByTag.get("StaticIP");
    if (group) {
      for (const item of group.items) {
        map.set(item.tag, item);
      }
    }
    return map;
  }, [groupsByTag]);

  const normalizedQuery = query.trim().toLowerCase();

  const displayedStaticNodes = useMemo(() => {
    const filtered = normalizedQuery
      ? staticNodes.filter((node) => {
          const hay = `${node.tag} ${node.server ?? ""} ${node.type ?? ""}`.toLowerCase();
          return hay.includes(normalizedQuery);
        })
      : staticNodes;
    if (!sortFastest) {
      return filtered;
    }
    return filtered
      .map((node, idx) => ({ node, idx, delay: staticGroupItems.get(node.tag)?.urlTestDelay ?? 0 }))
      .sort((a, b) => {
        const da = a.delay > 0 ? a.delay : Number.POSITIVE_INFINITY;
        const db = b.delay > 0 ? b.delay : Number.POSITIVE_INFINITY;
        if (da !== db) return da - db;
        return a.idx - b.idx;
      })
      .map((e) => e.node);
  }, [staticNodes, normalizedQuery, sortFastest, staticGroupItems]);

  const displayedGroupItems = useMemo(() => {
    const raw = activeGroup?.items ?? [];
    const filtered = normalizedQuery
      ? raw.filter((item) => `${item.tag} ${item.type}`.toLowerCase().includes(normalizedQuery))
      : raw;
    if (!sortFastest) {
      return filtered;
    }
    return filtered
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const da = a.item.urlTestDelay > 0 ? a.item.urlTestDelay : Number.POSITIVE_INFINITY;
        const db = b.item.urlTestDelay > 0 ? b.item.urlTestDelay : Number.POSITIVE_INFINITY;
        if (da !== db) return da - db;
        return a.idx - b.idx;
      })
      .map((e) => e.item);
  }, [activeGroup?.items, normalizedQuery, sortFastest]);

  const isStaticTab = activeTabDef?.kind === "static";
  const isUrlTestGroup = !isStaticTab && activeGroup?.type.toLowerCase() === "urltest";
  const isBatchTesting = testProgress !== null;

  // Per-group locate target: strictly the active node of the currently viewed tab's group
  const activeTabLocateTag = useMemo(() => {
    if (isStaticTab) {
      if (selectedTag && staticNodeMap.has(selectedTag)) {
        return selectedTag;
      }
      return groupsByTag.get("StaticIP")?.selected ?? "";
    }
    return activeGroup?.selected ?? "";
  }, [isStaticTab, selectedTag, staticNodeMap, groupsByTag, activeGroup]);

  const handleLocateInTab = () => {
    const targetTag = activeTabLocateTag;
    if (!targetTag) {
      return;
    }
    if (query) {
      setQuery("");
    }
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const scrollAndPulse = () => {
      const el = nodeElMapRef.current.get(targetTag);
      if (el) {
        el.scrollIntoView({
          behavior: reducedMotion ? "auto" : "smooth",
          block: "center",
        });
      }
      setLocatedTag(targetTag);
      if (locateTimerRef.current !== null) {
        window.clearTimeout(locateTimerRef.current);
      }
      locateTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          setLocatedTag(null);
        }
      }, 1800);
    };
    window.requestAnimationFrame(() => window.requestAnimationFrame(scrollAndPulse));
  };

  const handleSwitchTab = (tabId: string) => {
    if (tabId === resolvedTabId) return;
    cancelRunningTests();
    setQuery("");
    setLocatedTag(null);
    nodeElMapRef.current.clear();
    setActiveTabId(tabId);
  };

  const runTabUrlTest = () => {
    if (isBatchTesting) {
      cancelRunningTests();
      return;
    }

    const targets = isStaticTab
      ? displayedStaticNodes.map((n) => n.tag)
      : displayedGroupItems.map((it) => it.tag);
    if (targets.length === 0) {
      return;
    }

    const token = ++runTokenRef.current;

    if (isUrlTestGroup && activeGroup) {
      const baselines = new Map<string, string>();
      for (const tag of targets) {
        baselines.set(tag, latestSigsRef.current.get(tag) ?? "");
      }
      setTestingNodes(new Set(targets));
      setTestProgress({ done: 0, total: targets.length });
      api.urlTest(activeGroup.tag).catch(showError);

      void Promise.all(
        targets.map(async (tag) => {
          await waitForNodeUpdate(tag, baselines.get(tag) ?? "", 8500, token);
          markNodeFinished(tag, token, true);
        }),
      ).then(() => {
        if (!mountedRef.current || runTokenRef.current !== token) return;
        setTestingNodes(new Set());
        setTestProgress(null);
      });
      return;
    }

    const concurrency = targets.length <= 12 ? 1 : targets.length <= 35 ? 3 : 6;
    let cursor = 0;
    setTestingNodes(new Set());
    setTestProgress({ done: 0, total: targets.length });

    const worker = async () => {
      while (runTokenRef.current === token) {
        const idx = cursor++;
        if (idx >= targets.length) return;
        const tag = targets[idx];
        const baseline = latestSigsRef.current.get(tag) ?? "";
        if (mountedRef.current && runTokenRef.current === token) {
          setTestingNodes((prev) => {
            const next = new Set(prev);
            next.add(tag);
            return next;
          });
        }
        api.urlTest(tag).catch(() => {
          // timeout handled by waitForNodeUpdate
        });
        await waitForNodeUpdate(tag, baseline, isStaticTab ? 7000 : 5500, token);
        markNodeFinished(tag, token, true);
      }
    };

    void Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker())).then(() => {
      if (!mountedRef.current || runTokenRef.current !== token) return;
      setTestingNodes(new Set());
      setTestProgress(null);
    });
  };

  const handleTestSingle = (tag: string) => {
    if (testingNodes.has(tag)) return;
    if (isUrlTestGroup) {
      runTabUrlTest();
      return;
    }
    const token = runTokenRef.current;
    const baseline = latestSigsRef.current.get(tag) ?? "";
    setTestingNodes((prev) => {
      const next = new Set(prev);
      next.add(tag);
      return next;
    });
    api.urlTest(tag).catch(showError);
    void waitForNodeUpdate(tag, baseline, isStaticTab ? 7000 : 5500, token).then(() => {
      markNodeFinished(tag, token, false);
    });
  };

  const groupUsedAt = !isStaticTab && resolvedTabId ? usedHopIndexByTag.get(resolvedTabId) : undefined;
  const isGroupSelectedAsHop = !isStaticTab && selectedTag === resolvedTabId;
  const isGroupUsedElsewhere = groupUsedAt !== undefined && !isGroupSelectedAsHop;

  const activeGroupLeaf = !isStaticTab && resolvedTabId ? resolveLeaf(resolvedTabId, groupsByTag).leaf : "";
  const activeGroupLeafItem = activeGroup?.items.find((it) => it.tag === activeGroupLeaf);
  const activeGroupLeafDelay = activeGroupLeafItem?.urlTestDelay ?? 0;
  const activeGroupLeafTone = activeGroupLeafDelay > 0 ? urlTestDelayTone(activeGroupLeafDelay) : "";
  const subClock = formatSubClock(activeProvider?.updatedAt);
  const subTraffic = formatTrafficSummary(activeProvider?.userinfo, isZh);
  const quota = getTrafficUsage(activeProvider?.userinfo);

  const isEmpty = isStaticTab ? displayedStaticNodes.length === 0 : displayedGroupItems.length === 0;

  return (
    <Dialog onClose={onClose} className={styles.pickerDialog}>
      <div className={styles.modalShell}>
        <div className={styles.modalHeader}>
          <div className={styles.modalHeadRow}>
            <h1 className={styles.modalTitle}>{title}</h1>
            <IconButton aria-label={isZh ? "关闭" : "Close"} onClick={onClose}>
              <Icon name="close" size={18} />
            </IconButton>
          </div>
          {hops && pickerState && (
            <ChainPreviewBar hops={hops} pickerState={pickerState} isZh={isZh} />
          )}

          {pickerTabs.length > 0 && (
            <div
              className={styles.groupTabsBar}
              role="tablist"
              aria-label={isZh ? "按分组浏览节点" : "Browse nodes by group"}
            >
              {pickerTabs.map((t) => {
                const isActive = t.id === resolvedTabId;
                const isSelectedInThisTab =
                  t.kind === "static"
                    ? Boolean(selectedTag && staticNodeMap.has(selectedTag))
                    : selectedTag === t.id;
                const tabUsedAt = t.kind !== "static" ? usedHopIndexByTag.get(t.id) : undefined;
                const isTabUsedElsewhere = tabUsedAt !== undefined && !isSelectedInThisTab;

                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={cx(
                      styles.groupTab,
                      isActive && styles.groupTabActive,
                      t.kind === "static"
                        ? styles.groupTabStatic
                        : t.kind === "custom"
                          ? styles.groupTabCustom
                          : styles.groupTabAirport,
                    )}
                    onClick={() => handleSwitchTab(t.id)}
                  >
                    <Icon
                      name={t.kind === "static" ? "router" : t.kind === "custom" ? "folder" : "hub"}
                      size={14}
                    />
                    <span className={styles.groupTabLabel}>{t.label}</span>
                    <span className={styles.groupTabCount}>{t.count}</span>
                    {isSelectedInThisTab && (
                      <span
                        className={styles.groupTabDot}
                        title={isZh ? "当前这一跳在此分组" : "Current hop is in this group"}
                        aria-hidden="true"
                      />
                    )}
                    {isTabUsedElsewhere && (
                      <span className={styles.usedBadge}>{`HOP ${tabUsedAt + 1}`}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {!isStaticTab && activeTabDef && (
            <div className={styles.groupBanner}>
              <div className={styles.groupBannerInfo}>
                <div className={styles.groupBannerTitleRow}>
                  <span
                    className={cx(
                      styles.optionIcon,
                      activeTabDef.kind === "custom" ? styles.optionIconCustom : styles.optionIconAirport,
                    )}
                    aria-hidden="true"
                  >
                    <Icon name={activeTabDef.kind === "custom" ? "folder" : "hub"} size={15} />
                  </span>
                  <span className={styles.cardName}>{activeTabDef.label}</span>
                  <Badge tone="neutral">
                    {activeGroup
                      ? proxyDisplayType(activeGroup.type)
                      : activeProvider?.type === "selector" || activeCustomMeta?.type === "selector"
                        ? "Selector"
                        : "URLTest"}
                  </Badge>
                  {activeGroupLeaf && activeGroupLeaf !== activeTabDef.label && (
                    <span className={styles.groupBannerActiveLeaf} title={activeGroupLeaf}>
                      <span>{activeGroupLeaf}</span>
                      {activeGroupLeafDelay > 0 && (
                        <span className={cx(styles.delayPill, activeGroupLeafTone && styles[activeGroupLeafTone])}>
                          {activeGroupLeafDelay}ms
                        </span>
                      )}
                    </span>
                  )}
                </div>
                {(subClock || subTraffic || quota) && (
                  <div className={styles.groupBannerMeta}>
                    <span className={styles.metaText}>
                      {[
                        subClock ? (isZh ? `更新 ${subClock}` : `upd ${subClock}`) : "",
                        subTraffic ?? "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    {quota && (
                      <div className={styles.bannerQuotaTrack} aria-hidden="true">
                        <span
                          className={cx(styles.quotaFill, styles[quota.tone])}
                          style={{ width: `${quota.percent}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div className={styles.groupBannerActions}>
                {isGroupUsedElsewhere ? (
                  <span className={styles.usedBadge}>{`已用于 HOP ${groupUsedAt + 1}`}</span>
                ) : isGroupSelectedAsHop ? (
                  <span className={styles.selectedPill}>
                    <Icon name="check" size={13} />
                    <span>{isZh ? "当前此跳" : "Active Hop"}</span>
                  </span>
                ) : (
                  <Button
                    size="small"
                    variant="primary"
                    onClick={() => {
                      onClose();
                      onSelect(resolvedTabId);
                    }}
                  >
                    {isZh ? `选择「${activeTabDef.label}」作为此跳` : `Use ${activeTabDef.label}`}
                  </Button>
                )}
              </div>
            </div>
          )}

          <div className={styles.modalToolbar}>
            <div className={styles.searchWrap}>
              <span className={styles.searchIcon} aria-hidden="true">
                <Icon name="search" size={15} />
              </span>
              <input
                type="search"
                className={styles.searchInput}
                autoFocus
                value={query}
                placeholder={
                  isStaticTab
                    ? isZh
                      ? "在静态 IP 中搜索名称、地址或协议..."
                      : "Search static IPs, hosts, or protocols..."
                    : isZh
                      ? `在 ${activeTabDef?.label ?? ""} 中搜索节点...`
                      : `Search nodes in ${activeTabDef?.label ?? ""}...`
                }
                aria-label={isZh ? "搜索当前分组节点" : "Search nodes in current tab"}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className={styles.toolbarButtons}>
              <Button
                size="small"
                disabled={!activeTabLocateTag}
                title={
                  activeTabLocateTag
                    ? isZh
                      ? `定位本组正在使用的节点：${activeTabLocateTag}`
                      : `Locate active node in this group: ${activeTabLocateTag}`
                    : isZh
                      ? "本组暂无选中节点"
                      : "No active node in this group"
                }
                onClick={handleLocateInTab}
              >
                <LocateIcon />
                {isZh ? "定位当前" : "Locate"}
              </Button>
              <Button
                size="small"
                variant={sortFastest ? "primary" : undefined}
                title={
                  sortFastest
                    ? isZh
                      ? "已按最快延迟排序（点击恢复默认）"
                      : "Sorted by fastest (click for default)"
                    : isZh
                      ? "按最快延迟排序"
                      : "Sort by fastest latency"
                }
                onClick={() => setSortFastest((v) => !v)}
              >
                <Icon name="swap_vert" size={14} />
                {isZh ? (sortFastest ? "已按最快" : "按最快") : sortFastest ? "Fastest" : "Sort"}
              </Button>
              <Button
                size="small"
                variant={isBatchTesting ? "danger" : undefined}
                title={
                  isBatchTesting
                    ? isZh
                      ? "停止测速"
                      : "Stop testing"
                    : isZh
                      ? "测试当前分组全部节点延迟"
                      : "Test latency for all nodes in this group"
                }
                onClick={runTabUrlTest}
              >
                {isBatchTesting ? <Spinner /> : <Icon name="speed" size={14} />}
                {isBatchTesting && testProgress
                  ? isZh
                    ? `停止 ${testProgress.done}/${testProgress.total}`
                    : `Stop ${testProgress.done}/${testProgress.total}`
                  : isZh
                    ? "测速"
                    : "Test"}
              </Button>
            </div>
          </div>

          {testProgress && (
            <div className={styles.testProgressTrack} aria-hidden="true">
              <span
                className={styles.testProgressFill}
                style={{
                  width: `${Math.round((testProgress.done / Math.max(1, testProgress.total)) * 100)}%`,
                }}
              />
            </div>
          )}
        </div>

        <div className={styles.modalBody}>
          {isEmpty ? (
            <div className={styles.emptyBox}>
              <span>{isZh ? "没有匹配的节点" : "No matching nodes"}</span>
              {query && (
                <Button size="small" onClick={() => setQuery("")}>
                  {isZh ? "清空搜索" : "Clear Search"}
                </Button>
              )}
            </div>
          ) : isStaticTab ? (
            <div className={styles.cardGrid}>
              {displayedStaticNodes.map((node) => {
                const isSelected = selectedTag === node.tag;
                const usedAt = usedHopIndexByTag.get(node.tag);
                const isUsedElsewhere = usedAt !== undefined && !isSelected;
                const liveItem = staticGroupItems.get(node.tag);
                const delay = liveItem?.urlTestDelay ?? 0;
                const delayTone = delay > 0 ? urlTestDelayTone(delay) : "";
                const isTesting = testingNodes.has(node.tag);
                const isFresh = freshNodes.has(node.tag);
                const isLocated = locatedTag === node.tag;
                const endpoint = node.server
                  ? `${node.server}${node.serverPort ? `:${node.serverPort}` : ""}`
                  : "";

                return (
                  <div
                    key={node.tag}
                    ref={(el) => {
                      if (el) nodeElMapRef.current.set(node.tag, el);
                      else nodeElMapRef.current.delete(node.tag);
                    }}
                    className={cx(
                      styles.optionCard,
                      styles.optionCardStatic,
                      isSelected && styles.optionCardSelected,
                      isUsedElsewhere && styles.optionCardUsed,
                      isTesting && styles.cardTesting,
                      isFresh && styles.cardFresh,
                      isLocated && styles.cardLocated,
                    )}
                  >
                    <button
                      type="button"
                      className={styles.optionCardMain}
                      disabled={isUsedElsewhere}
                      onClick={() => {
                        onClose();
                        if (!isSelected) {
                          onSelect(node.tag);
                        }
                      }}
                    >
                      <div className={styles.cardTop}>
                        <span className={cx(styles.optionIcon, styles.optionIconStatic)} aria-hidden="true">
                          <Icon name="router" size={15} />
                        </span>
                        <span className={styles.cardName}>{node.tag}</span>
                        <Badge tone="neutral">{proxyDisplayType(node.type)}</Badge>
                        <span className={styles.cardTopEnd}>
                          {isUsedElsewhere ? (
                            <span className={styles.usedBadge}>{`HOP ${usedAt + 1}`}</span>
                          ) : isSelected ? (
                            <span className={styles.selectedPill}>
                              <Icon name="check" size={13} />
                              <span>{isZh ? "当前" : "Active"}</span>
                            </span>
                          ) : null}
                        </span>
                      </div>

                      {endpoint && (
                        <div className={styles.cardEndpoint} title={endpoint}>
                          {endpoint}
                        </div>
                      )}

                      <div className={styles.cardMetaRow}>
                        {isTesting ? (
                          <span className={styles.metaText}>{isZh ? "测速中..." : "Testing..."}</span>
                        ) : delay > 0 ? (
                          <span className={cx(styles.delayPill, delayTone && styles[delayTone])}>
                            {delay}ms
                          </span>
                        ) : (
                          <span className={styles.metaText}>{isZh ? "未测速" : "Not tested"}</span>
                        )}
                      </div>
                    </button>

                    <button
                      type="button"
                      className={styles.cardTestBtn}
                      disabled={isTesting}
                      title={isZh ? `立即测速：${node.tag}` : `Test latency for ${node.tag}`}
                      aria-label={isZh ? `测速 ${node.tag}` : `Test ${node.tag}`}
                      onClick={() => handleTestSingle(node.tag)}
                    >
                      {isTesting ? <Spinner /> : <Icon name="speed" size={14} />}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={styles.cardGrid}>
              {displayedGroupItems.map((item) => {
                const isActiveMember = activeGroup?.selected === item.tag;
                const delay = item.urlTestDelay;
                const delayTone = delay > 0 ? urlTestDelayTone(delay) : "";
                const isTesting = testingNodes.has(item.tag);
                const isFresh = freshNodes.has(item.tag);
                const isLocated = locatedTag === item.tag;
                const canSelectMember = Boolean(activeGroup?.selectable);
                const cardDisabled = !canSelectMember && isGroupUsedElsewhere;

                return (
                  <div
                    key={item.tag}
                    ref={(el) => {
                      if (el) nodeElMapRef.current.set(item.tag, el);
                      else nodeElMapRef.current.delete(item.tag);
                    }}
                    className={cx(
                      styles.optionCard,
                      activeTabDef?.kind === "custom" ? styles.optionCardCustom : styles.optionCardAirport,
                      isActiveMember && styles.optionCardSelected,
                      cardDisabled && styles.optionCardUsed,
                      isTesting && styles.cardTesting,
                      isFresh && styles.cardFresh,
                      isLocated && styles.cardLocated,
                    )}
                  >
                    <button
                      type="button"
                      className={styles.optionCardMain}
                      disabled={cardDisabled}
                      title={
                        canSelectMember
                          ? isGroupUsedElsewhere
                            ? isZh
                              ? `切换 ${resolvedTabId} 的节点为 ${item.tag}`
                              : `Switch ${resolvedTabId} to ${item.tag}`
                            : isZh
                              ? `选择 ${item.tag} 并使用 ${resolvedTabId} 作为此跳`
                              : `Select ${item.tag} and use ${resolvedTabId}`
                          : isGroupUsedElsewhere
                            ? isZh
                              ? `${resolvedTabId} 已用于其他跳`
                              : `${resolvedTabId} is used in another hop`
                            : isZh
                              ? `URLTest 自动选优，点击选择「${resolvedTabId}」作为此跳`
                              : `URLTest auto-select, click to use ${resolvedTabId}`
                      }
                      onClick={() => {
                        if (canSelectMember && activeGroup) {
                          if (!isActiveMember) {
                            api.selectOutbound(activeGroup.tag, item.tag).catch(showError);
                          }
                          if (!isGroupUsedElsewhere) {
                            onClose();
                            if (!isGroupSelectedAsHop) {
                              onSelect(resolvedTabId);
                            }
                          }
                          return;
                        }
                        if (!isGroupUsedElsewhere) {
                          onClose();
                          if (!isGroupSelectedAsHop) {
                            onSelect(resolvedTabId);
                          }
                        }
                      }}
                    >
                      <div className={styles.cardTop}>
                        <span className={styles.cardName} title={item.tag}>
                          {item.tag}
                        </span>
                        <span className={styles.cardTopEnd}>
                          {isActiveMember && (
                            <span className={styles.selectedPill}>
                              <Icon name="check" size={13} />
                              <span>{isZh ? "当前" : "Active"}</span>
                            </span>
                          )}
                        </span>
                      </div>

                      <div className={styles.cardMetaRow}>
                        <Badge tone="neutral">{proxyDisplayType(item.type)}</Badge>
                        {isTesting ? (
                          <span className={styles.metaText}>{isZh ? "测速中..." : "Testing..."}</span>
                        ) : delay > 0 ? (
                          <span className={cx(styles.delayPill, delayTone && styles[delayTone])}>
                            {delay}ms
                          </span>
                        ) : (
                          <span className={styles.metaText}>{isZh ? "未测速" : "Not tested"}</span>
                        )}
                      </div>
                    </button>

                    <button
                      type="button"
                      className={styles.cardTestBtn}
                      disabled={isTesting}
                      title={
                        isUrlTestGroup
                          ? isZh
                            ? `触发 ${resolvedTabId} 整组测速`
                            : `Test ${resolvedTabId} group`
                          : isZh
                            ? `立即测速：${item.tag}`
                            : `Test latency for ${item.tag}`
                      }
                      aria-label={isZh ? `测速 ${item.tag}` : `Test ${item.tag}`}
                      onClick={() => handleTestSingle(item.tag)}
                    >
                      {isTesting ? <Spinner /> : <Icon name="speed" size={14} />}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className={styles.modalFooter}>
          <div className={styles.footerActionsLeft}>
            {!airportsOnly && props.onOpenStaticManager && (
              <Button
                size="small"
                onClick={() => {
                  onClose();
                  props.onOpenStaticManager?.();
                }}
              >
                <Icon name="add" size={14} />
                {isZh ? "管理静态 IP" : "Manage Static IPs"}
              </Button>
            )}
            {props.onOpenCreateGroup && (
              <Button
                size="small"
                onClick={() => {
                  onClose();
                  props.onOpenCreateGroup?.();
                }}
              >
                <Icon name="add" size={14} />
                {isZh ? "新建分组 / 订阅" : "New Group / Sub"}
              </Button>
            )}
          </div>
          <Button size="small" onClick={onClose}>
            {isZh ? "关闭" : "Close"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function InsertableConnector(props: {
  insertIndex: number;
  canInsert: boolean;
  disabled: boolean;
  hops: string[];
  isZh: boolean;
  onOpenInsert: (insertIndex: number) => void;
}) {
  const { insertIndex, canInsert, disabled, hops, isZh } = props;

  const insertTitle = useMemo(() => {
    if (insertIndex === 0) {
      return isZh ? "插在最前面（第 1 跳）" : "Insert at Start (Hop 1)";
    }
    if (insertIndex >= hops.length) {
      return isZh ? `追加到末尾（第 ${hops.length + 1} 跳）` : `Append at End (Hop ${hops.length + 1})`;
    }
    return isZh
      ? `插在 ${hops[insertIndex - 1]} 与 ${hops[insertIndex]} 之间`
      : `Insert between ${hops[insertIndex - 1]} & ${hops[insertIndex]}`;
  }, [insertIndex, hops, isZh]);

  if (!canInsert) {
    return (
      <span className={styles.plainConnector} aria-hidden="true">
        <span className={styles.connectorLine} />
        <svg className={styles.connectorChevron} viewBox="0 0 10 10" width="10" height="10" fill="none">
          <path
            d="M2.5 1.75L6.75 5L2.5 8.25"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }

  return (
    <div className={styles.insertConnector}>
      <span className={styles.connectorLine} aria-hidden="true" />
      <button
        type="button"
        className={styles.insertBtn}
        disabled={disabled}
        title={insertTitle}
        aria-label={insertTitle}
        onClick={() => props.onOpenInsert(insertIndex)}
      >
        <Icon name="add" size={14} />
      </button>
      <span className={styles.connectorLine} aria-hidden="true" />
      <svg className={styles.connectorChevron} viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
        <path
          d="M2.5 1.75L6.75 5L2.5 8.25"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function HopNodeCard(props: {
  hop: string;
  idx: number;
  total: number;
  kind: "airport" | "custom" | "static";
  subLabel: string;
  subTitle: string;
  onSubClick?: () => void;
  disabled: boolean;
  isZh: boolean;
  onOpenReplace: () => void;
  onMoveLeft?: () => void;
  onMoveRight?: () => void;
  onRemove?: () => void;
}) {
  const { hop, idx, total, kind, subLabel, subTitle, disabled, isZh } = props;
  const isStatic = kind === "static";
  const isCustom = kind === "custom";
  const kindLabel = isStatic
    ? isZh
      ? "静态 IP"
      : "STATIC IP"
    : isCustom
      ? isZh
        ? "自定义"
        : "CUSTOM"
      : isZh
        ? "机场"
        : "AIRPORT";

  return (
    <div
      className={cx(
        styles.hopNode,
        isStatic ? styles.hopNodeStatic : isCustom ? styles.hopNodeCustom : styles.hopNodeAirport,
      )}
    >
      <div className={styles.hopTop}>
        <span className={styles.hopKind}>
          <span
            className={cx(
              styles.hopKindDot,
              isStatic ? styles.dotStatic : isCustom ? styles.dotCustom : styles.dotAirport,
            )}
            aria-hidden="true"
          />
          <span>{`HOP ${idx + 1} · ${kindLabel}`}</span>
        </span>
        {total > 1 && (
          <div className={styles.hopActions}>
            {props.onMoveLeft && (
              <button
                type="button"
                className={styles.hopActionBtn}
                disabled={disabled}
                title={isZh ? "前移一跳" : "Move earlier"}
                aria-label={isZh ? `将第 ${idx + 1} 跳前移` : `Move hop ${idx + 1} left`}
                onClick={props.onMoveLeft}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M10 3.5L5.5 8L10 12.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
            {props.onMoveRight && (
              <button
                type="button"
                className={styles.hopActionBtn}
                disabled={disabled}
                title={isZh ? "后移一跳" : "Move later"}
                aria-label={isZh ? `将第 ${idx + 1} 跳后移` : `Move hop ${idx + 1} right`}
                onClick={props.onMoveRight}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M6 3.5L10.5 8L6 12.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
            {props.onRemove && (
              <button
                type="button"
                className={cx(styles.hopActionBtn, styles.hopActionDanger)}
                disabled={disabled}
                title={isZh ? "移除此跳" : "Remove hop"}
                aria-label={isZh ? `移除第 ${idx + 1} 跳` : `Remove hop ${idx + 1}`}
                onClick={props.onRemove}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        className={styles.hopTrigger}
        disabled={disabled}
        aria-label={isZh ? `第 ${idx + 1} 跳：${hop}，点击更换节点` : `Hop ${idx + 1}: ${hop}, click to change`}
        onClick={props.onOpenReplace}
      >
        <span
          className={cx(
            styles.triggerIcon,
            isStatic ? styles.optionIconStatic : isCustom ? styles.optionIconCustom : styles.optionIconAirport,
          )}
          aria-hidden="true"
        >
          <Icon name={isStatic ? "router" : isCustom ? "folder" : "hub"} size={15} />
        </span>
        <span className={styles.triggerName}>{hop}</span>
        <span className={styles.triggerChevron} aria-hidden="true">
          <Icon name="unfold_more" size={16} />
        </span>
      </button>

      {subLabel && (
        props.onSubClick ? (
          <button
            type="button"
            className={styles.hopSubBtn}
            title={subTitle}
            onClick={props.onSubClick}
          >
            {subLabel}
          </button>
        ) : (
          <div className={styles.hopSubText} title={subTitle}>
            {subLabel}
          </div>
        )
      )}
    </div>
  );
}

export function AirportPickerBox(props: {
  label: string;
  selectedAirport: string;
  airports: string[];
  customGroups: CustomGroupInfo[];
  groupsByTag: Map<string, Group>;
  providersByName: Map<string, SubscriptionProvider>;
  resolveLeaf: ResolveLeafFn;
  onSelectAirport: (tag: string) => void;
  onLocateNode: (groupTag: string, nodeTag: string) => void;
  onOpenCreateGroup?: () => void;
  isZh: boolean;
}) {
  const { label, selectedAirport, airports, customGroups, groupsByTag, providersByName, resolveLeaf, isZh } = props;
  const [open, setOpen] = useState(false);

  const resolved = selectedAirport ? resolveLeaf(selectedAirport, groupsByTag) : { path: [], leaf: "" };
  const leaf = resolved.leaf;
  const leafGroup =
    resolved.path.length >= 2 ? resolved.path[resolved.path.length - 2] : selectedAirport;
  const emptyUsed = useMemo(() => new Map<string, number>(), []);
  const isCustomSelected = customGroups.some((cg) => cg.name === selectedAirport);

  return (
    <div className={cx(styles.hopNode, isCustomSelected ? styles.hopNodeCustom : styles.hopNodeAirport)}>
      <div className={styles.hopTop}>
        <span className={styles.hopKind}>
          <span
            className={cx(styles.hopKindDot, isCustomSelected ? styles.dotCustom : styles.dotAirport)}
            aria-hidden="true"
          />
          <span>{label}</span>
        </span>
      </div>
      <button
        type="button"
        className={styles.hopTrigger}
        aria-label={isZh ? `海外出口：${selectedAirport}，点击更换` : `Overseas exit: ${selectedAirport}`}
        onClick={() => setOpen(true)}
      >
        <span
          className={cx(styles.triggerIcon, isCustomSelected ? styles.optionIconCustom : styles.optionIconAirport)}
          aria-hidden="true"
        >
          <Icon name={isCustomSelected ? "folder" : "hub"} size={15} />
        </span>
        <span className={styles.triggerName}>{selectedAirport || "--"}</span>
        <span className={styles.triggerChevron} aria-hidden="true">
          <Icon name="unfold_more" size={16} />
        </span>
      </button>
      {leaf && leaf !== selectedAirport && (
        <button
          type="button"
          className={styles.hopSubBtn}
          title={isZh ? `点击定位：${leaf}` : `Locate ${leaf}`}
          onClick={() => props.onLocateNode(leafGroup, leaf)}
        >
          {leaf}
        </button>
      )}
      {open && (
        <NodePickerDialog
          title={isZh ? "选择海外出口分组" : "Select Overseas Group"}
          selectedTag={selectedAirport}
          usedHopIndexByTag={emptyUsed}
          airports={airports}
          customGroups={customGroups}
          staticNodes={[]}
          groupsByTag={groupsByTag}
          providersByName={providersByName}
          resolveLeaf={resolveLeaf}
          airportsOnly
          isZh={isZh}
          onSelect={props.onSelectAirport}
          onClose={() => setOpen(false)}
          onOpenCreateGroup={props.onOpenCreateGroup}
        />
      )}
    </div>
  );
}

export function ChainPipeline(props: {
  hops: string[];
  airports: string[];
  customGroups: CustomGroupInfo[];
  staticNodes: StaticNodeInfo[];
  groupsByTag: Map<string, Group>;
  providersByName: Map<string, SubscriptionProvider>;
  detours: Record<string, OutboundDetourInfo>;
  chainSaving: boolean;
  onUpdateChain: (nextHops: string[]) => void;
  onLocateNode: (groupTag: string, nodeTag: string) => void;
  onOpenStaticManager?: () => void;
  onOpenCreateGroup?: () => void;
  resolveLeaf: ResolveLeafFn;
  isZh: boolean;
}) {
  const {
    hops,
    airports,
    customGroups,
    staticNodes,
    groupsByTag,
    providersByName,
    detours,
    chainSaving,
    resolveLeaf,
    isZh,
  } = props;
  const [pickerState, setPickerState] = useState<ChainPickerState | null>(null);

  const staticNodeMap = useMemo(
    () => new Map(staticNodes.map((n) => [n.tag, n])),
    [staticNodes],
  );
  const customGroupSet = useMemo(
    () => new Set(customGroups.map((cg) => cg.name)),
    [customGroups],
  );

  const usedHopIndexByTag = useMemo(() => {
    const map = new Map<string, number>();
    hops.forEach((tag, idx) => map.set(tag, idx));
    return map;
  }, [hops]);

  const hasUnusedOption = useMemo(
    () =>
      airports.some((a) => !usedHopIndexByTag.has(a)) ||
      customGroups.some((cg) => !usedHopIndexByTag.has(cg.name)) ||
      staticNodes.some((n) => !usedHopIndexByTag.has(n.tag)),
    [airports, customGroups, staticNodes, usedHopIndexByTag],
  );

  const canInsert = hops.length < 3 && hasUnusedOption;

  const handleInsert = (insertIndex: number, tag: string) => {
    const next = [...hops.slice(0, insertIndex), tag, ...hops.slice(insertIndex)];
    props.onUpdateChain(next);
  };

  const handleReplace = (idx: number, tag: string) => {
    const next = [...hops];
    next[idx] = tag;
    props.onUpdateChain(next);
  };

  const handleSwap = (a: number, b: number) => {
    const next = [...hops];
    const tmp = next[a];
    next[a] = next[b];
    next[b] = tmp;
    props.onUpdateChain(next);
  };

  const handleRemove = (idx: number) => {
    props.onUpdateChain(hops.filter((_, i) => i !== idx));
  };

  const modalTitle = useMemo(() => {
    if (!pickerState) {
      return "";
    }
    if (pickerState.mode === "replace") {
      return isZh ? `更换第 ${pickerState.idx + 1} 跳节点` : `Replace Hop ${pickerState.idx + 1}`;
    }
    const i = pickerState.insertIndex;
    if (i === 0) {
      return isZh ? "在最前面插入节点（第 1 跳）" : "Insert Node at Start (Hop 1)";
    }
    if (i >= hops.length) {
      return isZh ? `在末尾追加节点（第 ${hops.length + 1} 跳）` : `Append Node at End (Hop ${hops.length + 1})`;
    }
    return isZh
      ? `插在 ${hops[i - 1]} 与 ${hops[i]} 之间`
      : `Insert between ${hops[i - 1]} & ${hops[i]}`;
  }, [pickerState, hops, isZh]);

  return (
    <>
      <InsertableConnector
        insertIndex={0}
        canInsert={canInsert}
        disabled={chainSaving}
        hops={hops}
        isZh={isZh}
        onOpenInsert={(insertIndex) => setPickerState({ mode: "insert", insertIndex })}
      />
      {hops.map((hop, idx) => {
        const staticNode = staticNodeMap.get(hop);
        const isStatic = Boolean(staticNode);
        const isCustom = !isStatic && customGroupSet.has(hop);
        const kind: "airport" | "custom" | "static" = isStatic ? "static" : isCustom ? "custom" : "airport";
        const resolved = !isStatic ? resolveLeaf(hop, groupsByTag) : null;
        const leaf = resolved?.leaf ?? "";
        const leafGroup =
          resolved && resolved.path.length >= 2
            ? resolved.path[resolved.path.length - 2]
            : hop;
        const staticServer = staticNode?.server || detours[hop]?.server || "";
        const subLabel = isStatic ? staticServer : leaf && leaf !== hop ? leaf : "";
        const subTitle = isStatic
          ? isZh
            ? `点击定位静态 IP：${hop}`
            : `Locate static IP ${hop}`
          : isZh
            ? `点击定位：${leaf}`
            : `Locate ${leaf}`;

        return (
          <div key={`${idx}-${hop}`} className={styles.hopGroup}>
            <HopNodeCard
              hop={hop}
              idx={idx}
              total={hops.length}
              kind={kind}
              subLabel={subLabel}
              subTitle={subTitle}
              onSubClick={
                subLabel
                  ? isStatic
                    ? () => props.onLocateNode("StaticIP", hop)
                    : () => props.onLocateNode(leafGroup, leaf)
                  : undefined
              }
              disabled={chainSaving}
              isZh={isZh}
              onOpenReplace={() => setPickerState({ mode: "replace", idx })}
              onMoveLeft={idx > 0 ? () => handleSwap(idx - 1, idx) : undefined}
              onMoveRight={idx < hops.length - 1 ? () => handleSwap(idx, idx + 1) : undefined}
              onRemove={hops.length > 1 ? () => handleRemove(idx) : undefined}
            />
            <InsertableConnector
              insertIndex={idx + 1}
              canInsert={canInsert}
              disabled={chainSaving}
              hops={hops}
              isZh={isZh}
              onOpenInsert={(insertIndex) => setPickerState({ mode: "insert", insertIndex })}
            />
          </div>
        );
      })}
      {pickerState && (
        <NodePickerDialog
          title={modalTitle}
          selectedTag={pickerState.mode === "replace" ? hops[pickerState.idx] : undefined}
          hops={hops}
          pickerState={pickerState}
          usedHopIndexByTag={usedHopIndexByTag}
          airports={airports}
          customGroups={customGroups}
          staticNodes={staticNodes}
          groupsByTag={groupsByTag}
          providersByName={providersByName}
          resolveLeaf={resolveLeaf}
          isZh={isZh}
          onSelect={(tag) => {
            if (pickerState.mode === "replace") {
              handleReplace(pickerState.idx, tag);
            } else {
              handleInsert(pickerState.insertIndex, tag);
            }
          }}
          onClose={() => setPickerState(null)}
          onOpenStaticManager={props.onOpenStaticManager}
          onOpenCreateGroup={props.onOpenCreateGroup}
        />
      )}
    </>
  );
}
