import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

import { proxyDisplayType, urlTestDelayTone } from "../api/format";
import type { OutboundDetourInfo, StaticNodeInfo } from "../api/subscriptions";
import { useDismiss } from "../app/hooks";
import { useLatestRef } from "../app/useLatest";
import { Icon } from "../components/Icon";
import type { Group } from "../gen/daemon/started_service_pb";
import { cx } from "../lib/cx";
import styles from "./ChainPipeline.module.css";

type PickerTab = "all" | "airports" | "static";

type ResolveLeafFn = (
  startTag: string,
  groupsByTag: Map<string, Group>,
) => { path: string[]; leaf: string };

function useAnchoredPopover(
  anchorRef: RefObject<HTMLElement | null>,
  popoverRef: RefObject<HTMLDivElement | null>,
  open: boolean,
  onDismiss: () => void,
) {
  const dismissRef = useLatestRef(onDismiss);
  useLayoutEffect(() => {
    if (!open || !anchorRef.current || !popoverRef.current) {
      return;
    }
    const pop = popoverRef.current;
    const anchor = anchorRef.current;
    const anchorRect = anchor.getBoundingClientRect();

    if (typeof pop.showPopover === "function") {
      try {
        pop.showPopover();
      } catch {
        // Already open or unsupported in current environment.
      }
    }

    const popRect = pop.getBoundingClientRect();
    const margin = 10;
    const gap = 8;

    let left = anchorRect.left;
    if (left + popRect.width > window.innerWidth - margin) {
      left = anchorRect.right - popRect.width;
    }
    left = Math.max(margin, Math.min(left, window.innerWidth - popRect.width - margin));

    let top = anchorRect.bottom + gap;
    const openUp =
      top + popRect.height > window.innerHeight - margin &&
      anchorRect.top - popRect.height - gap >= margin;
    if (openUp) {
      top = anchorRect.top - popRect.height - gap;
    }

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.dataset.placement = openUp ? "top" : "bottom";

    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || pop.contains(event.target)) {
        return;
      }
      if (!event.target.contains(anchor)) {
        return;
      }
      dismissRef.current();
    };
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      if (typeof pop.hidePopover === "function") {
        try {
          pop.hidePopover();
        } catch {
          // Ignore if already closed.
        }
      }
    };
  }, [open, anchorRef, popoverRef, dismissRef]);
}

function NodePickerPopover(props: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  title: string;
  selectedTag?: string;
  usedHopIndexByTag: Map<string, number>;
  airports: string[];
  staticNodes: StaticNodeInfo[];
  groupsByTag: Map<string, Group>;
  resolveLeaf: ResolveLeafFn;
  airportsOnly?: boolean;
  isZh: boolean;
  onSelect: (tag: string) => void;
  onClose: () => void;
}) {
  const {
    open,
    anchorRef,
    title,
    selectedTag,
    usedHopIndexByTag,
    airports,
    staticNodes,
    groupsByTag,
    resolveLeaf,
    airportsOnly,
    isZh,
    onSelect,
    onClose,
  } = props;
  const popoverRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<PickerTab>("all");

  useEffect(() => {
    if (open) {
      setTab("all");
    }
  }, [open]);

  useAnchoredPopover(anchorRef, popoverRef, open, onClose);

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

  if (!open) {
    return null;
  }

  const showStatic = !airportsOnly && staticNodes.length > 0;
  const showTabs = showStatic && airports.length > 0;
  const renderAirports = airports.length > 0 && (tab === "all" || tab === "airports");
  const renderStatic = showStatic && (tab === "all" || tab === "static");

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") {
      return;
    }
    const options = Array.from(
      popoverRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [],
    );
    if (options.length === 0) {
      return;
    }
    event.preventDefault();
    if (event.key === "Home") {
      options[0]?.focus();
      return;
    }
    if (event.key === "End") {
      options[options.length - 1]?.focus();
      return;
    }
    const idx = options.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      idx === -1
        ? event.key === "ArrowDown"
          ? 0
          : options.length - 1
        : (idx + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    options[next]?.focus();
  };

  return (
    <div
      ref={popoverRef}
      popover="manual"
      className={styles.pickerPopover}
      role="listbox"
      aria-label={title}
      onKeyDown={handleKeyDown}
    >
      <div className={styles.pickerHeader}>
        <span className={styles.pickerTitle}>{title}</span>
        {showTabs && (
          <div className={styles.pickerTabs} role="tablist" aria-label={isZh ? "节点类型筛选" : "Filter node type"}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "all"}
              className={cx(styles.pickerTab, tab === "all" && styles.pickerTabActive)}
              onClick={() => setTab("all")}
            >
              {isZh ? "全部" : "All"}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "airports"}
              className={cx(styles.pickerTab, tab === "airports" && styles.pickerTabActive)}
              onClick={() => setTab("airports")}
            >
              {isZh ? `机场 (${airports.length})` : `Airports (${airports.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "static"}
              className={cx(styles.pickerTab, tab === "static" && styles.pickerTabActive)}
              onClick={() => setTab("static")}
            >
              {isZh ? `静态 IP (${staticNodes.length})` : `Static (${staticNodes.length})`}
            </button>
          </div>
        )}
      </div>

      <div className={styles.pickerScroll}>
        {renderAirports && (
          <div className={styles.pickerGroup}>
            {showStatic && (
              <div className={styles.pickerGroupLabel}>
                <span className={cx(styles.pickerGroupDot, styles.dotAirport)} aria-hidden="true" />
                <span>{isZh ? "机场订阅" : "AIRPORT SUBSCRIPTIONS"}</span>
              </div>
            )}
            {airports.map((tag) => {
              const isSelected = selectedTag === tag;
              const usedAt = usedHopIndexByTag.get(tag);
              const isUsedElsewhere = usedAt !== undefined && !isSelected;
              const group = groupsByTag.get(tag);
              const leaf = resolveLeaf(tag, groupsByTag).leaf;
              const count = group?.items.length ?? 0;

              return (
                <button
                  key={tag}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={isUsedElsewhere}
                  className={cx(
                    styles.pickerOption,
                    isSelected && styles.pickerOptionSelected,
                    isUsedElsewhere && styles.pickerOptionUsed,
                  )}
                  onClick={() => {
                    onClose();
                    if (!isSelected) {
                      onSelect(tag);
                    }
                  }}
                >
                  <span className={cx(styles.optionIcon, styles.optionIconAirport)} aria-hidden="true">
                    <Icon name="hub" size={14} />
                  </span>
                  <span className={styles.optionBody}>
                    <span className={styles.optionName}>{tag}</span>
                    {leaf && leaf !== tag && (
                      <span className={styles.optionSub}>{leaf}</span>
                    )}
                  </span>
                  <span className={styles.optionTail}>
                    {isUsedElsewhere ? (
                      <span className={styles.usedBadge}>{`HOP ${usedAt + 1}`}</span>
                    ) : (
                      <>
                        {count > 0 && (
                          <span className={styles.countChip}>
                            {isZh ? `${count} 节点` : `${count}`}
                          </span>
                        )}
                        {isSelected && (
                          <span className={styles.checkMark} aria-hidden="true">
                            <Icon name="check" size={15} />
                          </span>
                        )}
                      </>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {renderStatic && (
          <div className={styles.pickerGroup}>
            {airports.length > 0 && (
              <div className={styles.pickerGroupLabel}>
                <span className={cx(styles.pickerGroupDot, styles.dotStatic)} aria-hidden="true" />
                <span>{isZh ? "静态 IP 落地" : "STATIC IP NODES"}</span>
              </div>
            )}
            {staticNodes.map((node) => {
              const isSelected = selectedTag === node.tag;
              const usedAt = usedHopIndexByTag.get(node.tag);
              const isUsedElsewhere = usedAt !== undefined && !isSelected;
              const liveItem = staticGroupItems.get(node.tag);
              const delay = liveItem?.delay ?? 0;
              const delayTone = delay > 0 ? urlTestDelayTone(delay) : "";

              return (
                <button
                  key={node.tag}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={isUsedElsewhere}
                  className={cx(
                    styles.pickerOption,
                    isSelected && styles.pickerOptionSelected,
                    isUsedElsewhere && styles.pickerOptionUsed,
                  )}
                  onClick={() => {
                    onClose();
                    if (!isSelected) {
                      onSelect(node.tag);
                    }
                  }}
                >
                  <span className={cx(styles.optionIcon, styles.optionIconStatic)} aria-hidden="true">
                    <Icon name="router" size={14} />
                  </span>
                  <span className={styles.optionBody}>
                    <span className={styles.optionName}>{node.tag}</span>
                    {node.server && (
                      <span className={styles.optionSub}>{node.server}</span>
                    )}
                  </span>
                  <span className={styles.optionTail}>
                    {isUsedElsewhere ? (
                      <span className={styles.usedBadge}>{`HOP ${usedAt + 1}`}</span>
                    ) : (
                      <>
                        {delay > 0 ? (
                          <span className={cx(styles.delayPill, delayTone && styles[delayTone])}>
                            {delay}ms
                          </span>
                        ) : (
                          <span className={styles.countChip}>
                            {proxyDisplayType(node.type)}
                          </span>
                        )}
                        {isSelected && (
                          <span className={styles.checkMark} aria-hidden="true">
                            <Icon name="check" size={15} />
                          </span>
                        )}
                      </>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function InsertableConnector(props: {
  insertIndex: number;
  canInsert: boolean;
  disabled: boolean;
  hops: string[];
  airports: string[];
  staticNodes: StaticNodeInfo[];
  groupsByTag: Map<string, Group>;
  resolveLeaf: ResolveLeafFn;
  usedHopIndexByTag: Map<string, number>;
  isZh: boolean;
  onInsert: (insertIndex: number, tag: string) => void;
}) {
  const { insertIndex, canInsert, disabled, hops, isZh } = props;
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  useDismiss(containerRef, open, () => setOpen(false));

  useEffect(() => {
    if (disabled) {
      setOpen(false);
    }
  }, [disabled, hops]);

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
    <div ref={containerRef} className={cx(styles.insertConnector, open && styles.insertConnectorOpen)}>
      <span className={styles.connectorLine} aria-hidden="true" />
      <button
        ref={btnRef}
        type="button"
        className={cx(styles.insertBtn, open && styles.insertBtnOpen)}
        disabled={disabled}
        title={insertTitle}
        aria-label={insertTitle}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((prev) => !prev)}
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
      <NodePickerPopover
        open={open}
        anchorRef={btnRef}
        title={insertTitle}
        usedHopIndexByTag={props.usedHopIndexByTag}
        airports={props.airports}
        staticNodes={props.staticNodes}
        groupsByTag={props.groupsByTag}
        resolveLeaf={props.resolveLeaf}
        isZh={isZh}
        onSelect={(tag) => props.onInsert(insertIndex, tag)}
        onClose={() => {
          setOpen(false);
          btnRef.current?.focus();
        }}
      />
    </div>
  );
}

function HopNodeCard(props: {
  hop: string;
  idx: number;
  total: number;
  isStatic: boolean;
  subLabel: string;
  subTitle: string;
  onSubClick?: () => void;
  airports: string[];
  staticNodes: StaticNodeInfo[];
  groupsByTag: Map<string, Group>;
  resolveLeaf: ResolveLeafFn;
  usedHopIndexByTag: Map<string, number>;
  disabled: boolean;
  isZh: boolean;
  onReplace: (newTag: string) => void;
  onMoveLeft?: () => void;
  onMoveRight?: () => void;
  onRemove?: () => void;
}) {
  const { hop, idx, total, isStatic, subLabel, subTitle, disabled, isZh } = props;
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useDismiss(containerRef, open, () => setOpen(false));

  useEffect(() => {
    if (disabled) {
      setOpen(false);
    }
  }, [disabled, hop]);

  const title = isZh ? `替换第 ${idx + 1} 跳节点` : `Replace Hop ${idx + 1}`;

  return (
    <div
      ref={containerRef}
      className={cx(
        styles.hopNode,
        isStatic ? styles.hopNodeStatic : styles.hopNodeAirport,
        open && styles.hopNodeOpen,
      )}
    >
      <div className={styles.hopTop}>
        <span className={styles.hopKind}>
          <span
            className={cx(styles.hopKindDot, isStatic ? styles.dotStatic : styles.dotAirport)}
            aria-hidden="true"
          />
          <span>{`HOP ${idx + 1} · ${isStatic ? (isZh ? "静态 IP" : "STATIC IP") : isZh ? "机场" : "AIRPORT"}`}</span>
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
        ref={triggerRef}
        type="button"
        className={cx(styles.hopTrigger, open && styles.hopTriggerOpen)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={isZh ? `第 ${idx + 1} 跳：${hop}，点击切换` : `Hop ${idx + 1}: ${hop}, click to change`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span
          className={cx(styles.triggerIcon, isStatic ? styles.optionIconStatic : styles.optionIconAirport)}
          aria-hidden="true"
        >
          <Icon name={isStatic ? "router" : "hub"} size={15} />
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

      <NodePickerPopover
        open={open}
        anchorRef={triggerRef}
        title={title}
        selectedTag={hop}
        usedHopIndexByTag={props.usedHopIndexByTag}
        airports={props.airports}
        staticNodes={props.staticNodes}
        groupsByTag={props.groupsByTag}
        resolveLeaf={props.resolveLeaf}
        isZh={isZh}
        onSelect={props.onReplace}
        onClose={() => {
          setOpen(false);
          triggerRef.current?.focus();
        }}
      />
    </div>
  );
}

export function AirportPickerBox(props: {
  label: string;
  selectedAirport: string;
  airports: string[];
  groupsByTag: Map<string, Group>;
  resolveLeaf: ResolveLeafFn;
  onSelectAirport: (tag: string) => void;
  onLocateNode: (groupTag: string, nodeTag: string) => void;
  isZh: boolean;
}) {
  const { label, selectedAirport, airports, groupsByTag, resolveLeaf, isZh } = props;
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useDismiss(containerRef, open, () => setOpen(false));

  const resolved = selectedAirport ? resolveLeaf(selectedAirport, groupsByTag) : { path: [], leaf: "" };
  const leaf = resolved.leaf;
  const leafGroup =
    resolved.path.length >= 2 ? resolved.path[resolved.path.length - 2] : selectedAirport;
  const emptyUsed = useMemo(() => new Map<string, number>(), []);

  return (
    <div ref={containerRef} className={cx(styles.hopNode, styles.hopNodeAirport, open && styles.hopNodeOpen)}>
      <div className={styles.hopTop}>
        <span className={styles.hopKind}>
          <span className={cx(styles.hopKindDot, styles.dotAirport)} aria-hidden="true" />
          <span>{label}</span>
        </span>
      </div>
      <button
        ref={triggerRef}
        type="button"
        className={cx(styles.hopTrigger, open && styles.hopTriggerOpen)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={isZh ? `海外出口机场：${selectedAirport}，点击切换` : `Overseas airport: ${selectedAirport}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={cx(styles.triggerIcon, styles.optionIconAirport)} aria-hidden="true">
          <Icon name="hub" size={15} />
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
      <NodePickerPopover
        open={open}
        anchorRef={triggerRef}
        title={isZh ? "选择海外出口机场" : "Select Overseas Airport"}
        selectedTag={selectedAirport}
        usedHopIndexByTag={emptyUsed}
        airports={airports}
        staticNodes={[]}
        groupsByTag={groupsByTag}
        resolveLeaf={resolveLeaf}
        airportsOnly
        isZh={isZh}
        onSelect={props.onSelectAirport}
        onClose={() => {
          setOpen(false);
          triggerRef.current?.focus();
        }}
      />
    </div>
  );
}

export function ChainPipeline(props: {
  hops: string[];
  airports: string[];
  staticNodes: StaticNodeInfo[];
  groupsByTag: Map<string, Group>;
  detours: Record<string, OutboundDetourInfo>;
  chainSaving: boolean;
  onUpdateChain: (nextHops: string[]) => void;
  onLocateNode: (groupTag: string, nodeTag: string) => void;
  resolveLeaf: ResolveLeafFn;
  isZh: boolean;
}) {
  const { hops, airports, staticNodes, groupsByTag, detours, chainSaving, resolveLeaf, isZh } = props;

  const staticNodeMap = useMemo(
    () => new Map(staticNodes.map((n) => [n.tag, n])),
    [staticNodes],
  );

  const usedHopIndexByTag = useMemo(() => {
    const map = new Map<string, number>();
    hops.forEach((tag, idx) => map.set(tag, idx));
    return map;
  }, [hops]);

  const hasUnusedOption = useMemo(
    () =>
      airports.some((a) => !usedHopIndexByTag.has(a)) ||
      staticNodes.some((n) => !usedHopIndexByTag.has(n.tag)),
    [airports, staticNodes, usedHopIndexByTag],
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

  return (
    <>
      <InsertableConnector
        insertIndex={0}
        canInsert={canInsert}
        disabled={chainSaving}
        hops={hops}
        airports={airports}
        staticNodes={staticNodes}
        groupsByTag={groupsByTag}
        resolveLeaf={resolveLeaf}
        usedHopIndexByTag={usedHopIndexByTag}
        isZh={isZh}
        onInsert={handleInsert}
      />
      {hops.map((hop, idx) => {
        const staticNode = staticNodeMap.get(hop);
        const isStatic = Boolean(staticNode);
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
              isStatic={isStatic}
              subLabel={subLabel}
              subTitle={subTitle}
              onSubClick={
                subLabel
                  ? isStatic
                    ? () => props.onLocateNode("StaticIP", hop)
                    : () => props.onLocateNode(leafGroup, leaf)
                  : undefined
              }
              airports={airports}
              staticNodes={staticNodes}
              groupsByTag={groupsByTag}
              resolveLeaf={resolveLeaf}
              usedHopIndexByTag={usedHopIndexByTag}
              disabled={chainSaving}
              isZh={isZh}
              onReplace={(tag) => handleReplace(idx, tag)}
              onMoveLeft={idx > 0 ? () => handleSwap(idx - 1, idx) : undefined}
              onMoveRight={idx < hops.length - 1 ? () => handleSwap(idx, idx + 1) : undefined}
              onRemove={hops.length > 1 ? () => handleRemove(idx) : undefined}
            />
            <InsertableConnector
              insertIndex={idx + 1}
              canInsert={canInsert}
              disabled={chainSaving}
              hops={hops}
              airports={airports}
              staticNodes={staticNodes}
              groupsByTag={groupsByTag}
              resolveLeaf={resolveLeaf}
              usedHopIndexByTag={usedHopIndexByTag}
              isZh={isZh}
              onInsert={handleInsert}
            />
          </div>
        );
      })}
    </>
  );
}
