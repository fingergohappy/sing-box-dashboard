import { useMemo, useState } from "react";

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
import type { Group } from "../gen/daemon/started_service_pb";
import { cx } from "../lib/cx";
import styles from "./ChainPipeline.module.css";

type PickerTab = "all" | "airports" | "custom" | "static";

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
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<PickerTab>("all");
  const [testingTags, setTestingTags] = useState<Set<string>>(() => new Set());

  const staticGroupItems = useMemo(() => {
    const map = new Map<string, { delay: number; type: string }>();
    const group = groupsByTag.get("StaticIP");
    if (group) {
      for (const item of group.items) {
        map.set(item.tag, { delay: item.urlTestDelay, type: item.type });
      }
    }
    return map;
  }, [groupsByTag]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredAirports = useMemo(() => {
    if (!normalizedQuery) {
      return airports;
    }
    return airports.filter((tag) => {
      if (tag.toLowerCase().includes(normalizedQuery)) {
        return true;
      }
      const leaf = resolveLeaf(tag, groupsByTag).leaf;
      return leaf.toLowerCase().includes(normalizedQuery);
    });
  }, [airports, normalizedQuery, resolveLeaf, groupsByTag]);

  const filteredCustom = useMemo(() => {
    if (!normalizedQuery) {
      return customGroups;
    }
    return customGroups.filter((cg) => {
      if (cg.name.toLowerCase().includes(normalizedQuery)) {
        return true;
      }
      const leaf = resolveLeaf(cg.name, groupsByTag).leaf;
      return leaf.toLowerCase().includes(normalizedQuery);
    });
  }, [customGroups, normalizedQuery, resolveLeaf, groupsByTag]);

  const filteredStatic = useMemo(() => {
    if (airportsOnly) {
      return [];
    }
    if (!normalizedQuery) {
      return staticNodes;
    }
    return staticNodes.filter((node) => {
      const hay = `${node.tag} ${node.server ?? ""} ${node.type ?? ""}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [airportsOnly, staticNodes, normalizedQuery]);

  const showStaticSection = !airportsOnly && staticNodes.length > 0;
  const showCustomSection = customGroups.length > 0;
  const activeCategoryCount =
    (airports.length > 0 ? 1 : 0) + (showCustomSection ? 1 : 0) + (showStaticSection ? 1 : 0);
  const showTabs = activeCategoryCount > 1;
  const renderAirports = filteredAirports.length > 0 && (tab === "all" || tab === "airports");
  const renderCustom = filteredCustom.length > 0 && (tab === "all" || tab === "custom");
  const renderStatic = filteredStatic.length > 0 && (tab === "all" || tab === "static");
  const isEmpty = !renderAirports && !renderCustom && !renderStatic;

  const handleTestStatic = (tag: string) => {
    if (testingTags.has(tag)) {
      return;
    }
    setTestingTags((prev) => {
      const next = new Set(prev);
      next.add(tag);
      return next;
    });
    api
      .urlTest(tag)
      .catch(showError)
      .finally(() => {
        window.setTimeout(() => {
          setTestingTags((prev) => {
            if (!prev.has(tag)) return prev;
            const next = new Set(prev);
            next.delete(tag);
            return next;
          });
        }, 450);
      });
  };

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
                  airportsOnly
                    ? isZh
                      ? "搜索机场或当前节点..."
                      : "Search airports or active node..."
                    : isZh
                      ? "搜索机场、静态 IP、地址或协议..."
                      : "Search airports, static IPs, hosts, or protocols..."
                }
                aria-label={isZh ? "搜索节点" : "Search nodes"}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {showTabs && (
              <div
                className={styles.filterTabs}
                role="tablist"
                aria-label={isZh ? "节点类型筛选" : "Filter node type"}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "all"}
                  className={cx(styles.filterTab, tab === "all" && styles.filterTabActive)}
                  onClick={() => setTab("all")}
                >
                  {isZh ? "全部" : "All"}
                </button>
                {airports.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "airports"}
                    className={cx(styles.filterTab, tab === "airports" && styles.filterTabActive)}
                    onClick={() => setTab("airports")}
                  >
                    {isZh ? `机场 (${filteredAirports.length})` : `Airports (${filteredAirports.length})`}
                  </button>
                )}
                {showCustomSection && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "custom"}
                    className={cx(styles.filterTab, tab === "custom" && styles.filterTabActive)}
                    onClick={() => setTab("custom")}
                  >
                    {isZh ? `自定义 (${filteredCustom.length})` : `Custom (${filteredCustom.length})`}
                  </button>
                )}
                {showStaticSection && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "static"}
                    className={cx(styles.filterTab, tab === "static" && styles.filterTabActive)}
                    onClick={() => setTab("static")}
                  >
                    {isZh ? `静态 IP (${filteredStatic.length})` : `Static (${filteredStatic.length})`}
                  </button>
                )}
              </div>
            )}
          </div>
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
          ) : (
            <>
              {renderAirports && (
                <section className={styles.modalSection}>
                  {showStaticSection && (
                    <div className={styles.sectionHeader}>
                      <span className={cx(styles.sectionDot, styles.dotAirport)} aria-hidden="true" />
                      <span>{isZh ? "机场订阅" : "AIRPORT SUBSCRIPTIONS"}</span>
                      <span className={styles.sectionCount}>{filteredAirports.length}</span>
                    </div>
                  )}
                  <div className={styles.cardGrid}>
                    {filteredAirports.map((tag) => {
                      const isSelected = selectedTag === tag;
                      const usedAt = usedHopIndexByTag.get(tag);
                      const isUsedElsewhere = usedAt !== undefined && !isSelected;
                      const group = groupsByTag.get(tag);
                      const provider = providersByName.get(tag);
                      const leaf = resolveLeaf(tag, groupsByTag).leaf;
                      const leafItem = group?.items.find((it) => it.tag === leaf);
                      const leafDelay = leafItem?.urlTestDelay ?? 0;
                      const leafTone = leafDelay > 0 ? urlTestDelayTone(leafDelay) : "";
                      const count = group?.items.length ?? provider?.nodes ?? 0;
                      const subClock = formatSubClock(provider?.updatedAt);
                      const subTraffic = formatTrafficSummary(provider?.userinfo, isZh);
                      const quota = getTrafficUsage(provider?.userinfo);

                      return (
                        <div
                          key={tag}
                          className={cx(
                            styles.optionCard,
                            styles.optionCardAirport,
                            isSelected && styles.optionCardSelected,
                            isUsedElsewhere && styles.optionCardUsed,
                          )}
                        >
                          <button
                            type="button"
                            className={styles.optionCardMain}
                            disabled={isUsedElsewhere}
                            onClick={() => {
                              onClose();
                              if (!isSelected) {
                                onSelect(tag);
                              }
                            }}
                          >
                            <div className={styles.cardTop}>
                              <span className={cx(styles.optionIcon, styles.optionIconAirport)} aria-hidden="true">
                                <Icon name="hub" size={15} />
                              </span>
                              <span className={styles.cardName}>{tag}</span>
                              {provider && (
                                <Badge tone="neutral">
                                  {provider.type === "selector" ? "Selector" : "URLTest"}
                                </Badge>
                              )}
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

                            {leaf && leaf !== tag && (
                              <div className={styles.cardLeafRow}>
                                <span className={styles.cardLeafText} title={leaf}>
                                  {leaf}
                                </span>
                                {leafDelay > 0 && (
                                  <span className={cx(styles.delayPill, leafTone && styles[leafTone])}>
                                    {leafDelay}ms
                                  </span>
                                )}
                              </div>
                            )}

                            <div className={styles.cardMetaRow}>
                              <span className={styles.metaText}>
                                {[
                                  count > 0 ? (isZh ? `${count} 节点` : `${count} nodes`) : "",
                                  subClock ? (isZh ? `更新 ${subClock}` : `upd ${subClock}`) : "",
                                  subTraffic ?? "",
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </div>

                            {quota && (
                              <div className={styles.quotaTrack} aria-hidden="true">
                                <span
                                  className={cx(styles.quotaFill, styles[quota.tone])}
                                  style={{ width: `${quota.percent}%` }}
                                />
                              </div>
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {renderCustom && (
                <section className={styles.modalSection}>
                  {activeCategoryCount > 1 && (
                    <div className={styles.sectionHeader}>
                      <span className={cx(styles.sectionDot, styles.dotCustom)} aria-hidden="true" />
                      <span>{isZh ? "自定义分组" : "CUSTOM GROUPS"}</span>
                      <span className={styles.sectionCount}>{filteredCustom.length}</span>
                    </div>
                  )}
                  <div className={styles.cardGrid}>
                    {filteredCustom.map((cg) => {
                      const isSelected = selectedTag === cg.name;
                      const usedAt = usedHopIndexByTag.get(cg.name);
                      const isUsedElsewhere = usedAt !== undefined && !isSelected;
                      const group = groupsByTag.get(cg.name);
                      const leaf = resolveLeaf(cg.name, groupsByTag).leaf;
                      const leafItem = group?.items.find((it) => it.tag === leaf);
                      const leafDelay = leafItem?.urlTestDelay ?? 0;
                      const leafTone = leafDelay > 0 ? urlTestDelayTone(leafDelay) : "";
                      const count = group?.items.length ?? cg.nodes;

                      return (
                        <div
                          key={cg.name}
                          className={cx(
                            styles.optionCard,
                            styles.optionCardCustom,
                            isSelected && styles.optionCardSelected,
                            isUsedElsewhere && styles.optionCardUsed,
                          )}
                        >
                          <button
                            type="button"
                            className={styles.optionCardMain}
                            disabled={isUsedElsewhere}
                            onClick={() => {
                              onClose();
                              if (!isSelected) {
                                onSelect(cg.name);
                              }
                            }}
                          >
                            <div className={styles.cardTop}>
                              <span className={cx(styles.optionIcon, styles.optionIconCustom)} aria-hidden="true">
                                <Icon name="folder" size={15} />
                              </span>
                              <span className={styles.cardName}>{cg.name}</span>
                              <Badge tone="neutral">
                                {cg.type === "urltest" ? "URLTest" : "Selector"}
                              </Badge>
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

                            {leaf && leaf !== cg.name && (
                              <div className={styles.cardLeafRow}>
                                <span className={styles.cardLeafText} title={leaf}>
                                  {leaf}
                                </span>
                                {leafDelay > 0 && (
                                  <span className={cx(styles.delayPill, leafTone && styles[leafTone])}>
                                    {leafDelay}ms
                                  </span>
                                )}
                              </div>
                            )}

                            <div className={styles.cardMetaRow}>
                              <span className={styles.metaText}>
                                {isZh ? `${count} 节点 · 自定义分组` : `${count} nodes · Custom`}
                              </span>
                            </div>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {renderStatic && (
                <section className={styles.modalSection}>
                  {airports.length > 0 && (
                    <div className={styles.sectionHeader}>
                      <span className={cx(styles.sectionDot, styles.dotStatic)} aria-hidden="true" />
                      <span>{isZh ? "静态 IP 落地池" : "STATIC IP POOL"}</span>
                      <span className={styles.sectionCount}>{filteredStatic.length}</span>
                    </div>
                  )}
                  <div className={styles.cardGrid}>
                    {filteredStatic.map((node) => {
                      const isSelected = selectedTag === node.tag;
                      const usedAt = usedHopIndexByTag.get(node.tag);
                      const isUsedElsewhere = usedAt !== undefined && !isSelected;
                      const liveItem = staticGroupItems.get(node.tag);
                      const delay = liveItem?.delay ?? 0;
                      const delayTone = delay > 0 ? urlTestDelayTone(delay) : "";
                      const isTesting = testingTags.has(node.tag);
                      const endpoint = node.server
                        ? `${node.server}${node.serverPort ? `:${node.serverPort}` : ""}`
                        : "";

                      return (
                        <div
                          key={node.tag}
                          className={cx(
                            styles.optionCard,
                            styles.optionCardStatic,
                            isSelected && styles.optionCardSelected,
                            isUsedElsewhere && styles.optionCardUsed,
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
                              {delay > 0 ? (
                                <span className={cx(styles.delayPill, delayTone && styles[delayTone])}>
                                  {delay}ms
                                </span>
                              ) : (
                                <span className={styles.metaText}>
                                  {isZh ? "未测速" : "Not tested"}
                                </span>
                              )}
                            </div>
                          </button>

                          <button
                            type="button"
                            className={styles.cardTestBtn}
                            disabled={isTesting}
                            title={isZh ? `立即测速：${node.tag}` : `Test latency for ${node.tag}`}
                            aria-label={isZh ? `测速 ${node.tag}` : `Test ${node.tag}`}
                            onClick={() => handleTestStatic(node.tag)}
                          >
                            {isTesting ? <Spinner /> : <Icon name="speed" size={14} />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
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
            {isZh ? "取消" : "Cancel"}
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
