import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import type { Server } from "../api/config";
import { proxyDisplayType, urlTestDelayTone } from "../api/format";
import { useStream } from "../api/stream";
import {
  countryCodeToFlag,
  deleteCustomGroup,
  deleteNodeFromGroup,
  deleteSubscription,
  fetchChainState,
  fetchDnsLeak,
  fetchDnsSettings,
  fetchEgressIp,
  fetchInboundSettings,
  fetchSubscriptionStatus,
  flushDnsCache,
  formatSubClock,
  formatTrafficSummary,
  getTrafficUsage,
  refreshSubscription,
  reloadConfig,
  updateChainHops,
  updateDnsSettings,
  updateInboundMode,
  type ChainResponse,
  type DnsLeakResult,
  type DnsSettings,
  type DnsUpdatePayload,
  type EgressInfo,
  type InboundMode,
  type InboundSettings,
  type OutboundDetourInfo,
  type SubscriptionProvider,
  type SubscriptionRefreshResponse,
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
  MenuItem,
  Spinner,
  useContextMenu,
} from "../components/ui";
import type { Group, GroupItem } from "../gen/daemon/started_service_pb";
import { loadStoredString, saveStoredString } from "../lib/storage";
import { AirportPickerBox, ChainPipeline } from "./ChainPipeline";
import { AddNodesDialog, ConfirmDeleteDialog, CreateGroupDialog } from "./GroupManageDialogs";
import styles from "./GroupsView.module.css";
import { cx } from "../lib/cx";

const SORT_BY_DELAY_KEY = "groupsSortByDelay";
const ACTIVE_GROUP_TAB_KEY = "groupsActiveTab";

function LocateIcon() {
  return (
    <svg
      className="icon"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </svg>
  );
}

function sortItemsByDelay(items: GroupItem[]): GroupItem[] {
  return items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const da = a.item.urlTestDelay > 0 ? a.item.urlTestDelay : Number.POSITIVE_INFINITY;
      const db = b.item.urlTestDelay > 0 ? b.item.urlTestDelay : Number.POSITIVE_INFINITY;
      if (da !== db) {
        return da - db;
      }
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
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

function formatModeLabel(mode: string, isZh: boolean): string {
  if (!isZh) {
    return mode;
  }
  const lower = mode.toLowerCase();
  if (lower === "rule") return "分流 Rule";
  if (lower === "global") return "全局 Global";
  if (lower === "direct") return "直连 Direct";
  return mode;
}

function FlowConnector(props: { active?: boolean }) {
  return (
    <span
      className={cx(styles.flowConnector, props.active && styles.flowConnectorActive)}
      aria-hidden="true"
    >
      <span className={styles.flowLine} />
      <svg className={styles.flowChevron} viewBox="0 0 10 10" width="10" height="10" fill="none">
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

function EgressIpBox(props: {
  label: string;
  loading: boolean;
  info: EgressInfo | null;
  fallbackIp?: string;
  isZh: boolean;
  onRefresh?: () => void;
}) {
  const { info, loading, fallbackIp, isZh } = props;
  const flag = countryCodeToFlag(info?.countryCode);
  const ipText = info?.ip || fallbackIp || (loading ? (isZh ? "检测中..." : "Checking...") : "--");
  const geoParts = [info?.city, info?.country, info?.isp].filter(Boolean);
  const geoText = geoParts.length > 0 ? geoParts.join(" · ") : info?.latencyMs ? `${info.latencyMs}ms` : "";

  return (
    <div className={cx(styles.flowBox, styles.flowBoxExit)}>
      <div className={styles.flowBoxTop}>
        <span className={styles.flowBoxKind}>{props.label}</span>
        {props.onRefresh && (
          <button
            type="button"
            className={styles.ipRefreshBtn}
            title={isZh ? "重新检测出口 IP" : "Re-check exit IP"}
            aria-label={isZh ? "重新检测出口 IP" : "Re-check exit IP"}
            disabled={loading}
            onClick={props.onRefresh}
          >
            {loading ? <Spinner /> : <Icon name="sync" size={14} />}
          </button>
        )}
      </div>
      <div className={styles.flowBoxMain}>
        {flag && <span className={styles.flag}>{flag}</span>}
        <span className={styles.ipValue}>{ipText}</span>
      </div>
      {geoText && (
        <div className={styles.flowBoxSub} title={geoText}>
          {geoText}
        </div>
      )}
    </div>
  );
}

const DNS_PRESETS = [
  { id: "ali-cf", zh: "阿里 + CF (推荐)", en: "AliDNS + Cloudflare", directDns: "223.5.5.5", remoteDns: "1.1.1.1" },
  { id: "dnspod-google", zh: "腾讯 + Google", en: "DNSPod + Google", directDns: "119.29.29.29", remoteDns: "8.8.8.8" },
  { id: "ali2-cf", zh: "阿里备用 + CF", en: "AliDNS Alt + CF", directDns: "223.6.6.6", remoteDns: "1.1.1.1" },
] as const;

const DIRECT_DNS_OPTIONS = [
  { value: "223.5.5.5", zh: "阿里 DNS (223.5.5.5)", en: "AliDNS (223.5.5.5)" },
  { value: "119.29.29.29", zh: "腾讯 DNSPod (119.29.29.29)", en: "DNSPod (119.29.29.29)" },
  { value: "223.6.6.6", zh: "阿里备用 (223.6.6.6)", en: "AliDNS Alt (223.6.6.6)" },
] as const;

const REMOTE_DNS_OPTIONS = [
  { value: "1.1.1.1", zh: "Cloudflare DoH (1.1.1.1)", en: "Cloudflare DoH (1.1.1.1)" },
  { value: "8.8.8.8", zh: "Google DoH (8.8.8.8)", en: "Google DoH (8.8.8.8)" },
] as const;

function matchDnsPreset(settings: DnsSettings): string {
  const found = DNS_PRESETS.find(
    (p) => p.directDns === settings.directDns && p.remoteDns === settings.remoteDns,
  );
  return found ? found.id : "custom";
}

function EgressControlCard(props: {
  modeList: string[];
  currentMode: string;
  onModeChange: (mode: string) => void;
  groupsByTag: Map<string, Group>;
  providersByName: Map<string, SubscriptionProvider>;
  detours: Record<string, OutboundDetourInfo>;
  chainState: ChainResponse | null;
  chainSaving: boolean;
  onUpdateChain: (nextHops: string[]) => void;
  egressLoading: boolean;
  egressInfo: EgressInfo | null;
  onRefreshEgress: () => void;
  onSelectAirport: (tag: string) => void;
  onOpenStaticManager: () => void;
  onOpenCreateGroup: () => void;
  dnsSettings: DnsSettings | null;
  dnsSaving: boolean;
  dnsFlushing: boolean;
  dnsFlushed: boolean;
  onFlushDns: () => void;
  onApplyDns: (patch: DnsUpdatePayload) => void;
  inboundSettings: InboundSettings | null;
  inboundSaving: boolean;
  onSwitchInbound: (mode: InboundMode) => void;
  leakResult: DnsLeakResult | null;
  leakLoading: boolean;
  onCheckLeak: () => void;
  onLocateNode: (groupTag: string, nodeTag: string) => void;
  isZh: boolean;
}) {
  const { groupsByTag, detours, chainState, isZh } = props;
  const normalized = props.currentMode.toLowerCase();
  const proxyGroup = groupsByTag.get("Proxy");
  const aiGroup = groupsByTag.get("AI");

  const airportOptions = useMemo(() => proxyGroup?.items ?? [], [proxyGroup]);
  const selectedAirport = proxyGroup?.selected || airportOptions[0]?.tag || "";

  const airports = useMemo(
    () =>
      chainState?.options.airports.length
        ? chainState.options.airports
        : airportOptions.map((item) => item.tag),
    [chainState, airportOptions],
  );
  const customGroups = useMemo(
    () => chainState?.options.customGroups ?? [],
    [chainState],
  );
  const staticNodes = useMemo(
    () => chainState?.options.staticNodes ?? [],
    [chainState],
  );

  const chainHops = useMemo(() => {
    if (chainState?.hops?.length) {
      return chainState.hops;
    }
    const aiSel = aiGroup?.selected;
    if (aiSel && detours[aiSel]?.detour && selectedAirport) {
      return [selectedAirport, aiSel];
    }
    if (aiSel) {
      return [aiSel];
    }
    return selectedAirport ? [selectedAirport] : [];
  }, [chainState, aiGroup, detours, selectedAirport]);

  const lastHop = chainHops[chainHops.length - 1] ?? "";
  const lastHopServer =
    staticNodes.find((n) => n.tag === lastHop)?.server ?? detours[lastHop]?.server;

  const pulseTone =
    props.leakResult?.status === "leak"
      ? "danger"
      : normalized === "direct"
        ? "neutral"
        : "good";

  const leakTileTone =
    normalized === "direct"
      ? styles.bentoNeutral
      : props.leakResult?.status === "safe"
        ? styles.bentoSafe
        : props.leakResult?.status === "leak"
          ? styles.bentoDanger
          : props.leakResult?.status === "warn"
            ? styles.bentoWarn
            : styles.bentoNeutral;

  const uniqueResolvers = useMemo(() => {
    if (!props.leakResult?.dnsServers?.length) {
      return [];
    }
    const seen = new Set<string>();
    const out: { key: string; flag: string; label: string; ip: string }[] = [];
    for (const d of props.leakResult.dnsServers) {
      const label = d.org || d.country || d.countryCode || d.ip;
      const dedupeKey = `${d.countryCode || ""}:${label}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      out.push({
        key: d.ip,
        flag: countryCodeToFlag(d.countryCode),
        label,
        ip: d.ip,
      });
    }
    return out;
  }, [props.leakResult]);

  return (
    <section className={styles.heroCard} aria-label={isZh ? "出口中枢与隐身控制台" : "Network Command Center"}>
      <header className={styles.heroHeader}>
        <div className={styles.heroTitleGroup}>
          <span className={cx(styles.pulseDot, styles[pulseTone])} aria-hidden="true" />
          <h2 className={styles.heroTitle}>
            {isZh ? "出口中枢与隐身控制台" : "Network Command Center"}
          </h2>
          <div className={styles.heroPosture}>
            {props.inboundSettings && (
              <Badge tone={props.inboundSettings.mode === "tun" ? "info" : "neutral"}>
                {props.inboundSettings.mode === "tun"
                  ? "TUN"
                  : props.inboundSettings.mode === "system"
                    ? isZh
                      ? "系统代理"
                      : "System Proxy"
                    : isZh
                      ? "仅端口"
                      : "Port Only"}
              </Badge>
            )}
            {normalized !== "direct" && chainHops.length > 0 && (
              <Badge tone={chainHops.length > 1 ? "accent" : "neutral"}>
                {chainHops.length > 1
                  ? isZh
                    ? `${chainHops.length} 跳链式`
                    : `${chainHops.length}-Hop Chain`
                  : isZh
                    ? "单跳"
                    : "Single-Hop"}
              </Badge>
            )}
            {props.dnsSettings?.fakeipEnabled &&
              props.inboundSettings?.mode === "tun" &&
              normalized !== "direct" && (
                <Badge tone="good">{isZh ? "隐身零泄露" : "Zero-Leak"}</Badge>
              )}
            {props.chainSaving && (
              <span className={styles.dnsSaving}>
                <Spinner />
                <span>{isZh ? "应用链路中..." : "Applying chain..."}</span>
              </span>
            )}
          </div>
        </div>
        {props.egressInfo?.latencyMs ? (
          <span className={styles.heroLatency}>{props.egressInfo.latencyMs}ms</span>
        ) : null}
      </header>

      <div className={styles.controlMatrix}>
        {props.modeList.length > 1 && (
          <div className={styles.controlGroup}>
            <span className={styles.controlLabel}>{isZh ? "路由模式" : "Mode"}</span>
            <AdaptiveSegmented
              options={props.modeList.map((mode) => ({
                value: mode,
                label: formatModeLabel(mode, isZh),
              }))}
              value={props.currentMode}
              onChange={props.onModeChange}
            />
          </div>
        )}
        {props.inboundSettings && (
          <div className={styles.controlGroup}>
            <span className={styles.controlLabel}>{isZh ? "接管方式" : "Inbound"}</span>
            <div className={styles.controlInline}>
              <AdaptiveSegmented
                options={[
                  { value: "tun", label: isZh ? "TUN 全局" : "TUN" },
                  { value: "system", label: isZh ? "系统代理" : "System Proxy" },
                  { value: "port", label: isZh ? "仅端口" : "Port Only" },
                ]}
                value={props.inboundSettings.mode}
                onChange={(val) => {
                  if (props.inboundSaving) return;
                  const next = val as InboundMode;
                  if (next !== props.inboundSettings?.mode) {
                    props.onSwitchInbound(next);
                  }
                }}
              />
              {props.inboundSaving && (
                <span className={styles.dnsSaving}>
                  <Spinner />
                  <span>{isZh ? "切换中..." : "Switching..."}</span>
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      <div className={styles.pipelineSection}>
        {normalized === "direct" ? (
          <div className={styles.flowTrack}>
            <div className={cx(styles.flowBox, styles.flowBoxLocal)}>
              <div className={styles.flowBoxKind}>{isZh ? "LOCAL · 起点" : "LOCAL"}</div>
              <div className={styles.flowBoxMain}>{isZh ? "本机" : "Local"}</div>
            </div>
            <FlowConnector active={false} />
            <div className={cx(styles.flowBox, styles.flowBoxDirect)}>
              <div className={styles.flowBoxKind}>{isZh ? "DIRECT · 直连" : "DIRECT"}</div>
              <div className={styles.flowBoxMain}>{isZh ? "直连 Direct" : "Direct"}</div>
              <div className={styles.flowBoxSub}>{isZh ? "不经过任何代理" : "Bypass all proxies"}</div>
            </div>
            <FlowConnector active={false} />
            <EgressIpBox
              label={isZh ? "EXIT · 当前公网 IP" : "EXIT · PUBLIC IP"}
              loading={props.egressLoading}
              info={props.egressInfo}
              isZh={isZh}
              onRefresh={props.onRefreshEgress}
            />
          </div>
        ) : normalized === "global" ? (
          <div className={styles.flowTrack}>
            <div className={cx(styles.flowBox, styles.flowBoxLocal)}>
              <div className={styles.flowBoxKind}>{isZh ? "LOCAL · 全局" : "GLOBAL"}</div>
              <div className={styles.flowBoxMain}>{isZh ? "本机" : "Local"}</div>
            </div>
            <ChainPipeline
              hops={chainHops}
              airports={airports}
              customGroups={customGroups}
              staticNodes={staticNodes}
              groupsByTag={groupsByTag}
              providersByName={props.providersByName}
              detours={detours}
              chainSaving={props.chainSaving}
              onUpdateChain={props.onUpdateChain}
              onLocateNode={props.onLocateNode}
              onOpenStaticManager={props.onOpenStaticManager}
              onOpenCreateGroup={props.onOpenCreateGroup}
              resolveLeaf={resolveLeaf}
              isZh={isZh}
            />
            <EgressIpBox
              label={isZh ? "EXIT · 实测出口 IP" : "EXIT · LIVE IP"}
              loading={props.egressLoading}
              info={props.egressInfo}
              fallbackIp={lastHopServer}
              isZh={isZh}
              onRefresh={props.onRefreshEgress}
            />
          </div>
        ) : (
          <div className={styles.ruleTracks}>
            {proxyGroup && (
              <div className={styles.flowTrack}>
                <div className={cx(styles.flowBox, styles.flowBoxLocal)}>
                  <div className={styles.flowBoxKind}>{isZh ? "RULE · 海外默认" : "OVERSEAS"}</div>
                  <div className={styles.flowBoxMain}>{isZh ? "本机" : "Local"}</div>
                </div>
                <FlowConnector active />
                <AirportPickerBox
                  label={isZh ? "AIRPORT · 海外出口" : "AIRPORT"}
                  selectedAirport={selectedAirport}
                  airports={airports}
                  customGroups={customGroups}
                  groupsByTag={groupsByTag}
                  providersByName={props.providersByName}
                  resolveLeaf={resolveLeaf}
                  onSelectAirport={props.onSelectAirport}
                  onLocateNode={props.onLocateNode}
                  onOpenCreateGroup={props.onOpenCreateGroup}
                  isZh={isZh}
                />
                <FlowConnector active />
                <EgressIpBox
                  label={isZh ? "EXIT · 海外实测 IP" : "EXIT · LIVE IP"}
                  loading={props.egressLoading}
                  info={props.egressInfo}
                  isZh={isZh}
                  onRefresh={props.onRefreshEgress}
                />
              </div>
            )}
            {aiGroup && (
              <div className={styles.flowTrack}>
                <div className={cx(styles.flowBox, styles.flowBoxLocal)}>
                  <div className={styles.flowBoxKind}>{isZh ? "RULE · AI / 专线" : "AI / CHAIN"}</div>
                  <div className={styles.flowBoxMain}>{isZh ? "本机" : "Local"}</div>
                </div>
                <ChainPipeline
                  hops={chainHops}
                  airports={airports}
                  customGroups={customGroups}
                  staticNodes={staticNodes}
                  groupsByTag={groupsByTag}
                  providersByName={props.providersByName}
                  detours={detours}
                  chainSaving={props.chainSaving}
                  onUpdateChain={props.onUpdateChain}
                  onLocateNode={props.onLocateNode}
                  onOpenStaticManager={props.onOpenStaticManager}
                  onOpenCreateGroup={props.onOpenCreateGroup}
                  resolveLeaf={resolveLeaf}
                  isZh={isZh}
                />
                <div className={cx(styles.flowBox, styles.flowBoxExit)}>
                  <div className={styles.flowBoxKind}>{isZh ? "EXIT · AI 出口" : "AI EXIT"}</div>
                  <div className={styles.flowBoxMain}>
                    <span className={styles.ipValue}>{lastHopServer || lastHop || "--"}</span>
                  </div>
                </div>
              </div>
            )}
            <div className={styles.cnHint}>
              {isZh ? "国内流量 (geosite-cn / geoip-cn)：本机 → 直连 Direct" : "CN Traffic (geosite-cn): Local → Direct"}
            </div>
          </div>
        )}
      </div>

      {props.dnsSettings && (
        <div className={styles.telemetryGrid}>
          <div className={styles.bentoTile}>
            <div className={styles.bentoHead}>
              <span className={styles.bentoTitle}>
                <Icon name="dns" size={14} />
                <span>{isZh ? "DNS 引擎" : "DNS Engine"}</span>
              </span>
              {props.dnsSaving ? (
                <span className={styles.dnsSaving}>
                  <Spinner />
                  <span>{isZh ? "切换中..." : "Applying..."}</span>
                </span>
              ) : (
                <Button size="small" disabled={props.dnsFlushing} onClick={props.onFlushDns}>
                  {props.dnsFlushing ? <Spinner /> : <Icon name={props.dnsFlushed ? "check" : "sync"} size={14} />}
                  {props.dnsFlushed ? (isZh ? "已清缓存" : "Flushed") : isZh ? "清缓存" : "Flush DNS"}
                </Button>
              )}
            </div>

            {props.inboundSettings && props.inboundSettings.mode !== "tun" ? (
              <>
                <div className={styles.dnsControls}>
                  <Badge tone={props.inboundSettings.mode === "system" ? "info" : "neutral"}>
                    {props.inboundSettings.mode === "system"
                      ? isZh
                        ? `系统代理 · :${props.inboundSettings.mixedPort || 7890}`
                        : `System Proxy · :${props.inboundSettings.mixedPort || 7890}`
                      : isZh
                        ? `仅端口 · :${props.inboundSettings.mixedPort || 7890} / :${props.inboundSettings.socksPort || 7891}`
                        : `Port Only · :${props.inboundSettings.mixedPort || 7890} / :${props.inboundSettings.socksPort || 7891}`}
                  </Badge>
                </div>
                <div className={styles.dnsCaption}>
                  {props.inboundSettings.mode === "system"
                    ? isZh
                      ? `系统代理模式：代理流量经 127.0.0.1:${props.inboundSettings.mixedPort || 7890} 由远端落地解析（零泄露），系统 DNS 已恢复默认网卡。`
                      : `System proxy: proxied apps resolve remotely via 127.0.0.1:${props.inboundSettings.mixedPort || 7890}; system DNS restored to default.`
                    : isZh
                      ? `仅本地端口：未开启 TUN 也未修改系统代理/DNS，仅向手动指向 :${props.inboundSettings.mixedPort || 7890} / :${props.inboundSettings.socksPort || 7891} 的应用提供代理。`
                      : `Port-only: TUN & system proxy off; point apps manually to :${props.inboundSettings.mixedPort || 7890} / :${props.inboundSettings.socksPort || 7891}.`}
                </div>
              </>
            ) : (
              <>
                <div className={styles.dnsControls}>
                  {normalized !== "direct" && (
                    <AdaptiveSegmented
                      options={[
                        { value: "fakeip", label: isZh ? "FakeIP 隐身" : "FakeIP Stealth" },
                        { value: "realip", label: isZh ? "真实 IP 兼容" : "Real-IP Compat" },
                      ]}
                      value={props.dnsSettings.fakeipEnabled ? "fakeip" : "realip"}
                      onChange={(val) => {
                        if (props.dnsSaving) return;
                        const nextFakeip = val === "fakeip";
                        if (nextFakeip !== props.dnsSettings?.fakeipEnabled) {
                          props.onApplyDns({ fakeipEnabled: nextFakeip });
                        }
                      }}
                    />
                  )}
                  {normalized === "direct" ? (
                    <select
                      className={styles.hopSelect}
                      aria-label={isZh ? "选择直连 DNS" : "Select direct DNS"}
                      disabled={props.dnsSaving}
                      value={props.dnsSettings.directDns}
                      onChange={(e) => props.onApplyDns({ directDns: e.target.value })}
                    >
                      {DIRECT_DNS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {isZh ? `直连：${opt.zh}` : `Direct: ${opt.en}`}
                        </option>
                      ))}
                      {!DIRECT_DNS_OPTIONS.some((o) => o.value === props.dnsSettings?.directDns) && (
                        <option value={props.dnsSettings.directDns}>
                          {isZh ? `直连：${props.dnsSettings.directDns}` : `Direct: ${props.dnsSettings.directDns}`}
                        </option>
                      )}
                    </select>
                  ) : normalized === "global" ? (
                    props.dnsSettings.fakeipEnabled ? (
                      <Badge tone="good">
                        {props.dnsSettings.leakShield
                          ? isZh
                            ? "零泄露 · 远端落地解析"
                            : "Zero-Leak · Remote Exit"
                          : isZh
                            ? "FakeIP 秒连"
                            : "FakeIP Fast"}
                      </Badge>
                    ) : (
                      <select
                        className={styles.hopSelect}
                        aria-label={isZh ? "选择全局国外 DoH" : "Select global remote DoH"}
                        disabled={props.dnsSaving}
                        value={props.dnsSettings.remoteDns}
                        onChange={(e) => props.onApplyDns({ remoteDns: e.target.value })}
                      >
                        {REMOTE_DNS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {isZh ? opt.zh : opt.en}
                          </option>
                        ))}
                        {!REMOTE_DNS_OPTIONS.some((o) => o.value === props.dnsSettings?.remoteDns) && (
                          <option value={props.dnsSettings.remoteDns}>
                            {`DoH (${props.dnsSettings.remoteDns})`}
                          </option>
                        )}
                      </select>
                    )
                  ) : props.dnsSettings.fakeipEnabled ? (
                    <>
                      <select
                        className={styles.hopSelect}
                        aria-label={isZh ? "选择国内直连 DNS" : "Select CN direct DNS"}
                        disabled={props.dnsSaving}
                        value={props.dnsSettings.directDns}
                        onChange={(e) => props.onApplyDns({ directDns: e.target.value })}
                      >
                        {DIRECT_DNS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {isZh ? `国内：${opt.zh}` : `CN: ${opt.en}`}
                          </option>
                        ))}
                        {!DIRECT_DNS_OPTIONS.some((o) => o.value === props.dnsSettings?.directDns) && (
                          <option value={props.dnsSettings.directDns}>
                            {isZh ? `国内：${props.dnsSettings.directDns}` : `CN: ${props.dnsSettings.directDns}`}
                          </option>
                        )}
                      </select>
                      <Badge tone="good">
                        {props.dnsSettings.leakShield
                          ? isZh
                            ? "海外/AI 隐身"
                            : "Overseas/AI Stealth"
                          : isZh
                            ? "海外 FakeIP"
                            : "Overseas FakeIP"}
                      </Badge>
                    </>
                  ) : (
                    <select
                      className={styles.hopSelect}
                      aria-label={isZh ? "选择 DNS 预设线路" : "Select DNS preset"}
                      disabled={props.dnsSaving}
                      value={matchDnsPreset(props.dnsSettings)}
                      onChange={(e) => {
                        const preset = DNS_PRESETS.find((p) => p.id === e.target.value);
                        if (preset) {
                          props.onApplyDns({
                            directDns: preset.directDns,
                            remoteDns: preset.remoteDns,
                          });
                        }
                      }}
                    >
                      {DNS_PRESETS.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {isZh ? preset.zh : preset.en}
                        </option>
                      ))}
                      {matchDnsPreset(props.dnsSettings) === "custom" && (
                        <option value="custom">
                          {`${props.dnsSettings.directDns} + ${props.dnsSettings.remoteDns}`}
                        </option>
                      )}
                    </select>
                  )}
                </div>
                <div className={styles.dnsCaption}>
                  {normalized === "direct"
                    ? isZh
                      ? `直连解析：${props.dnsSettings.directDns}（已自动绕过 FakeIP 与代理 DNS）`
                      : `Direct DNS: ${props.dnsSettings.directDns} (FakeIP & proxy DNS bypassed)`
                    : normalized === "global"
                      ? props.dnsSettings.fakeipEnabled
                        ? isZh
                          ? `本机仅回 FakeIP (${props.dnsSettings.fakeipRange}) 并拦截 HTTPS/AAAA，域名全由落地节点远端解析（${props.dnsSettings.directDns} 仅静默引导机场）。`
                          : `Local FakeIP (${props.dnsSettings.fakeipRange}) + HTTPS/AAAA blocked; domains resolved on remote exit.`
                        : isZh
                          ? `全局真实 IP：DoH ${props.dnsSettings.remoteDns} 经 ${lastHop || selectedAirport} 出口解析。`
                          : `Global Real-IP: DoH ${props.dnsSettings.remoteDns} via ${lastHop || selectedAirport} exit.`
                      : props.dnsSettings.fakeipEnabled
                        ? isZh
                          ? `国内直连 ${props.dnsSettings.directDns} · 海外/AI 已隐身（FakeIP + 拦截 HTTPS/AAAA）。`
                          : `CN Direct ${props.dnsSettings.directDns} · Overseas/AI Stealth (FakeIP + HTTPS/AAAA blocked).`
                        : isZh
                          ? `国内直连 ${props.dnsSettings.directDns} · 海外 DoH ${props.dnsSettings.remoteDns}（AI 经落地解析）。`
                          : `CN Direct ${props.dnsSettings.directDns} · Overseas DoH ${props.dnsSettings.remoteDns} (AI via landing).`}
                </div>
              </>
            )}
          </div>

          <div className={cx(styles.bentoTile, leakTileTone)}>
            <div className={styles.bentoHead}>
              <span className={styles.bentoTitle}>
                <Icon name="speed" size={14} />
                <span>{isZh ? "DNS 泄露实时审计" : "Live DNS Leak Audit"}</span>
              </span>
              {normalized !== "direct" && (
                <Button size="small" disabled={props.leakLoading} onClick={props.onCheckLeak}>
                  {props.leakLoading ? <Spinner /> : <Icon name="sync" size={14} />}
                  {isZh ? "重测" : "Re-check"}
                </Button>
              )}
            </div>

            {normalized === "direct" ? (
              <div className={styles.dnsCaption}>
                {isZh ? "直连模式下流量直接走本地运营商，已跳过海外 DNS 泄露探测。" : "Direct mode active; overseas DNS leak probe paused."}
              </div>
            ) : props.leakLoading ? (
              <div className={styles.leakStatus}>
                <Badge tone="info">
                  <Spinner />
                  <span>{isZh ? "正在探测本机 TYPE65 与远端解析..." : "Probing local TYPE65 & remote DNS..."}</span>
                </Badge>
              </div>
            ) : props.leakResult ? (
              <>
                <div className={styles.leakStatus}>
                  <Badge
                    tone={
                      props.leakResult.status === "safe"
                        ? "good"
                        : props.leakResult.status === "leak"
                          ? "danger"
                          : props.leakResult.status === "warn"
                            ? "medium"
                            : "neutral"
                    }
                  >
                    {props.leakResult.status === "safe"
                      ? isZh
                        ? "✓ DNS 无泄露"
                        : "✓ No DNS Leak"
                      : props.leakResult.status === "leak"
                        ? isZh
                          ? "⚠ 发现 DNS 泄露"
                          : "⚠ DNS Leak"
                        : props.leakResult.status === "warn"
                          ? isZh
                            ? "⚠ 跨区解析"
                            : "⚠ Region Notice"
                          : isZh
                            ? "直连出口"
                            : "Direct Exit"}
                  </Badge>
                  <span
                    className={cx(
                      styles.leakDetail,
                      props.leakResult.status === "leak" && styles.leakDetailDanger,
                    )}
                  >
                    {isZh ? props.leakResult.summaryZh : props.leakResult.summaryEn}
                  </span>
                </div>
                {uniqueResolvers.length > 0 && (
                  <div className={styles.resolverChips}>
                    {uniqueResolvers.map((r) => (
                      <span key={r.key} className={styles.resolverChip} title={r.ip}>
                        {r.flag && <span className={styles.flag}>{r.flag}</span>}
                        <span>{r.label}</span>
                        <span className={styles.resolverIp}>{r.ip}</span>
                      </span>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className={styles.dnsCaption}>
                {isZh ? "暂未获取到探测结果，可点击右上角「重测」。" : "No leak probe result yet; click Re-check."}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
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
  const [reloadingConfig, setReloadingConfig] = useState(false);
  const [configReloaded, setConfigReloaded] = useState(false);
  const [configReloadNonce, setConfigReloadNonce] = useState(0);
  const [egressInfo, setEgressInfo] = useState<EgressInfo | null>(null);
  const [egressLoading, setEgressLoading] = useState(false);
  const [egressNonce, setEgressNonce] = useState(0);
  const [dnsSettings, setDnsSettings] = useState<DnsSettings | null>(null);
  const [dnsSaving, setDnsSaving] = useState(false);
  const [dnsFlushing, setDnsFlushing] = useState(false);
  const [dnsFlushed, setDnsFlushed] = useState(false);
  const [inboundSettings, setInboundSettings] = useState<InboundSettings | null>(null);
  const [inboundSaving, setInboundSaving] = useState(false);
  const [leakResult, setLeakResult] = useState<DnsLeakResult | null>(null);
  const [leakLoading, setLeakLoading] = useState(false);
  const [leakNonce, setLeakNonce] = useState(0);
  const [globalSortByDelay, setGlobalSortByDelay] = useState(
    () => loadStoredString(SORT_BY_DELAY_KEY) === "1",
  );
  const [activeTabTag, setActiveTabTag] = useState(() => loadStoredString(ACTIVE_GROUP_TAB_KEY));
  const [locateSignal, setLocateSignal] = useState<{
    groupTag: string;
    nodeTag: string;
    nonce: number;
  } | null>(null);
  const [createDialogTab, setCreateDialogTab] = useState<"subscription" | "custom" | "compose" | null>(null);
  const [addNodesTarget, setAddNodesTarget] = useState<{
    group: string;
    displayName: string;
    isCustom: boolean;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: "subscription"; name: string; count: number }
    | { kind: "custom-group"; name: string; count: number }
    | { kind: "node"; group: string; groupDisplayName: string; tag: string; isAirport: boolean }
    | null
  >(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [chainState, setChainState] = useState<ChainResponse | null>(null);
  const [chainSaving, setChainSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSubscriptionStatus(props.server, controller.signal).then((status) => {
      if (status && !controller.signal.aborted) {
        setProviders(status.providers);
        setDetours(status.detours ?? {});
      }
    });
    void fetchChainState(props.server, controller.signal).then((state) => {
      if (state && !controller.signal.aborted) {
        setChainState(state);
        if (state.detours) {
          setDetours(state.detours);
        }
      }
    });
    void fetchDnsSettings(props.server, controller.signal).then((settings) => {
      if (settings && !controller.signal.aborted) {
        setDnsSettings(settings);
      }
    });
    void fetchInboundSettings(props.server, controller.signal).then((settings) => {
      if (settings && !controller.signal.aborted) {
        setInboundSettings(settings);
      }
    });
    return () => controller.abort();
  }, [props.server, configReloadNonce]);

  const providersByName = useMemo(
    () => new Map(providers.map((provider) => [provider.name, provider])),
    [providers],
  );

  const groupsByTag = useMemo(
    () => new Map(groups.data.groups.map((group) => [group.tag, group])),
    [groups.data.groups],
  );

  const normalizedMode = currentMode.toLowerCase();
  const aiSelected = groupsByTag.get("AI")?.selected ?? "";
  const activeChainHops = useMemo(() => chainState?.hops ?? [], [chainState]);

  const routeFingerprint = useMemo(() => {
    const proxySel = groupsByTag.get("Proxy")?.selected ?? "";
    const proxyLeaf = proxySel ? resolveLeaf(proxySel, groupsByTag).leaf : "";
    const aiLeaf = aiSelected ? resolveLeaf(aiSelected, groupsByTag).leaf : "";
    return `${normalizedMode}|${proxySel}:${proxyLeaf}|${aiSelected}:${aiLeaf}|${activeChainHops.join(">")}`;
  }, [normalizedMode, groupsByTag, aiSelected, activeChainHops]);

  useEffect(() => {
    if (groups.data.groups.length === 0) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setEgressLoading(true);
      void fetchEgressIp(props.server, controller.signal)
        .then((info) => {
          if (!controller.signal.aborted) {
            setEgressInfo(info);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setEgressLoading(false);
          }
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [props.server, routeFingerprint, egressNonce, groups.data.groups.length]);

  useEffect(() => {
    if (groups.data.groups.length === 0 || normalizedMode === "direct") {
      setLeakResult(null);
      setLeakLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLeakLoading(true);
      void fetchDnsLeak(props.server, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) {
            setLeakResult(res);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLeakLoading(false);
          }
        });
    }, 800);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    props.server,
    routeFingerprint,
    normalizedMode,
    dnsSettings?.fakeipEnabled,
    inboundSettings?.mode,
    leakNonce,
    groups.data.groups.length,
  ]);

  const handleSelectAirport = (tag: string) => {
    const proxyGroup = groupsByTag.get("Proxy");
    if (proxyGroup && proxyGroup.selected !== tag) {
      api.selectOutbound("Proxy", tag).catch(showError);
    }
  };

  const handleUpdateChain = async (nextHops: string[]) => {
    if (chainSaving || nextHops.length === 0) {
      return;
    }
    setChainSaving(true);
    try {
      const res = await updateChainHops(props.server, nextHops);
      setChainState(res);
      if (res.detours) {
        setDetours(res.detours);
      }
      if (res.reloaded) {
        api.reconnectNow();
      }
      setEgressNonce((n) => n + 1);
    } catch (error) {
      showError(error);
    } finally {
      setChainSaving(false);
    }
  };

  const handleChainChanged = (res: ChainResponse, selectTab?: string) => {
    setChainState(res);
    if (res.detours) {
      setDetours(res.detours);
    }
    if (selectTab) {
      setActiveTabTag(selectTab);
      saveStoredString(ACTIVE_GROUP_TAB_KEY, selectTab);
    }
    api.reconnectNow();
    setEgressNonce((n) => n + 1);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteBusy) {
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      if (deleteTarget.kind === "subscription") {
        const res = await deleteSubscription(props.server, deleteTarget.name);
        handleSubscriptionChanged(res);
      } else if (deleteTarget.kind === "custom-group") {
        const res = await deleteCustomGroup(props.server, deleteTarget.name);
        handleChainChanged(res);
      } else {
        const res = await deleteNodeFromGroup(props.server, deleteTarget.group, deleteTarget.tag);
        handleChainChanged(res);
        if (deleteTarget.isAirport) {
          void fetchSubscriptionStatus(props.server).then((status) => {
            if (status) {
              setProviders(status.providers);
            }
          });
        }
      }
      setDeleteTarget(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error));
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleSelectStaticNode = (tag: string) => {
    if (chainState?.hops?.length) {
      const staticSet = new Set(chainState.options.staticNodes.map((n) => n.tag));
      const staticIdx = chainState.hops.findIndex((h) => staticSet.has(h));
      if (staticIdx >= 0 && chainState.hops[staticIdx] !== tag) {
        const next = [...chainState.hops];
        next[staticIdx] = tag;
        void handleUpdateChain(next);
        return;
      }
    }
    api.selectOutbound("StaticIP", tag).catch(showError);
  };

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

  const handleReloadConfig = async () => {
    if (reloadingConfig || refreshingTarget !== null || chainSaving) {
      return;
    }
    setReloadingConfig(true);
    try {
      const res = await reloadConfig(props.server);
      if (Array.isArray(res.providers)) {
        setProviders(res.providers);
      }
      if (res.detours) {
        setDetours(res.detours);
      }
      api.reconnectNow();
      setConfigReloadNonce((n) => n + 1);
      setEgressNonce((n) => n + 1);
      setConfigReloaded(true);
      window.setTimeout(() => setConfigReloaded(false), 2000);
    } catch (error) {
      showError(error);
    } finally {
      setReloadingConfig(false);
    }
  };

  const handleFlushDns = async () => {
    if (dnsFlushing) {
      return;
    }
    setDnsFlushing(true);
    try {
      const ok = await flushDnsCache(props.server);
      if (ok) {
        setDnsFlushed(true);
        window.setTimeout(() => setDnsFlushed(false), 2000);
        setEgressNonce((n) => n + 1);
      }
    } finally {
      setDnsFlushing(false);
    }
  };

  const handleApplyDns = async (patch: DnsUpdatePayload) => {
    if (dnsSaving || !dnsSettings) {
      return;
    }
    setDnsSaving(true);
    try {
      const updated = await updateDnsSettings(props.server, {
        fakeipEnabled: patch.fakeipEnabled ?? dnsSettings.fakeipEnabled,
        directDns: patch.directDns ?? dnsSettings.directDns,
        remoteDns: patch.remoteDns ?? dnsSettings.remoteDns,
        strategy: patch.strategy ?? dnsSettings.strategy,
      });
      setDnsSettings(updated);
      api.reconnectNow();
      setEgressNonce((n) => n + 1);
    } catch (error) {
      showError(error);
    } finally {
      setDnsSaving(false);
    }
  };

  const handleSwitchInbound = async (mode: InboundMode) => {
    if (inboundSaving) {
      return;
    }
    setInboundSaving(true);
    try {
      const updated = await updateInboundMode(props.server, mode);
      setInboundSettings(updated);
      api.reconnectNow();
      setEgressNonce((n) => n + 1);
    } catch (error) {
      showError(error);
    } finally {
      setInboundSaving(false);
    }
  };

  const handleSubscriptionChanged = (res: SubscriptionRefreshResponse) => {
    if (Array.isArray(res.providers)) {
      setProviders(res.providers);
    }
    if (res.detours) {
      setDetours(res.detours);
    }
    void fetchChainState(props.server).then((state) => {
      if (state) {
        setChainState(state);
      }
    });
    api.reconnectNow();
    setEgressNonce((n) => n + 1);
  };

  const toggleGlobalSort = () => {
    const next = !globalSortByDelay;
    setGlobalSortByDelay(next);
    saveStoredString(SORT_BY_DELAY_KEY, next ? "1" : "0");
  };

  const selectGroupTab = (tag: string) => {
    setActiveTabTag(tag);
    saveStoredString(ACTIVE_GROUP_TAB_KEY, tag);
  };

  const triggerLocate = (groupTag: string, nodeTag: string) => {
    if (!groupTag || !nodeTag) {
      return;
    }
    setActiveTabTag(groupTag);
    saveStoredString(ACTIVE_GROUP_TAB_KEY, groupTag);
    setLocateSignal((prev) => ({
      groupTag,
      nodeTag,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  const staticServersByTag = useMemo(() => {
    const map: Record<string, string> = {};
    for (const node of chainState?.options.staticNodes ?? []) {
      if (node.tag && node.server) {
        map[node.tag] = node.server;
      }
    }
    return map;
  }, [chainState]);

  const visibleGroups = useMemo(() => {
    const filtered = groups.data.groups.filter((g) => g.tag !== "AI" && g.tag !== "Proxy");
    const rank = (tag: string) => (tag === "StaticIP" ? 0 : 1);
    return filtered
      .map((group, idx) => ({ group, idx }))
      .sort((a, b) => {
        const ra = rank(a.group.tag);
        const rb = rank(b.group.tag);
        if (ra !== rb) return ra - rb;
        return a.idx - b.idx;
      })
      .map((entry) => entry.group);
  }, [groups.data.groups]);

  const activeGroupTagsInUse = useMemo(() => {
    const set = new Set<string>();
    const staticTagSet = new Set((chainState?.options.staticNodes ?? []).map((n) => n.tag));
    for (const hop of activeChainHops) {
      if (staticTagSet.has(hop)) {
        set.add("StaticIP");
      } else {
        set.add(hop);
      }
    }
    if (normalizedMode === "rule") {
      const proxySel = groupsByTag.get("Proxy")?.selected;
      if (proxySel) {
        set.add(proxySel);
      }
    }
    return set;
  }, [activeChainHops, chainState, normalizedMode, groupsByTag]);

  const resolvedActiveTag = useMemo(() => {
    if (activeTabTag && visibleGroups.some((g) => g.tag === activeTabTag)) {
      return activeTabTag;
    }
    return visibleGroups[0]?.tag ?? "";
  }, [activeTabTag, visibleGroups]);

  const activeGroup = useMemo(
    () => visibleGroups.find((g) => g.tag === resolvedActiveTag) ?? null,
    [visibleGroups, resolvedActiveTag],
  );

  const customGroupNameSet = useMemo(
    () => new Set((chainState?.options.customGroups ?? []).map((cg) => cg.name)),
    [chainState],
  );

  const openAddNodesForCurrentOrStatic = () => {
    if (activeGroup && (activeGroup.tag === "StaticIP" || customGroupNameSet.has(activeGroup.tag))) {
      setAddNodesTarget({
        group: activeGroup.tag,
        displayName: activeGroup.tag === "StaticIP" ? (isZh ? "静态 IP" : "Static IPs") : activeGroup.tag,
        isCustom: activeGroup.tag !== "StaticIP",
      });
      return;
    }
    setAddNodesTarget({
      group: "StaticIP",
      displayName: isZh ? "静态 IP" : "Static IPs",
      isCustom: false,
    });
  };

  return (
    <div className="page">
      <PageHeader
        title={t("Groups")}
        actions={
          groups.data.groups.length > 0 ? (
            <div className={styles.headerActions}>
              {(chainState !== null || groupsByTag.has("StaticIP")) && (
                <Button
                  size="small"
                  disabled={chainSaving || reloadingConfig}
                  onClick={openAddNodesForCurrentOrStatic}
                >
                  <Icon name="add" size={16} />
                  {isZh ? "添加节点" : "Add Node"}
                </Button>
              )}
              <Button
                size="small"
                disabled={refreshingTarget !== null || chainSaving || reloadingConfig}
                onClick={() => setCreateDialogTab("custom")}
              >
                <Icon name="add" size={16} />
                {isZh ? "新建分组" : "New Group"}
              </Button>
              {providers.length > 0 && (
                <Button
                  size="small"
                  disabled={refreshingTarget !== null || reloadingConfig}
                  onClick={() => void handleRefresh()}
                >
                  {refreshingTarget === "__all__" ? <Spinner /> : <Icon name="sync" size={16} />}
                  {isZh ? "全部更新" : "Update All"}
                </Button>
              )}
              {(providers.length > 0 || dnsSettings !== null || inboundSettings !== null || chainState !== null) && (
                <Button
                  size="small"
                  disabled={reloadingConfig || refreshingTarget !== null || chainSaving}
                  title={isZh ? "校验 conf.d 并重载 sing-box 配置" : "Validate conf.d and reload sing-box config"}
                  onClick={() => void handleReloadConfig()}
                >
                  {reloadingConfig ? (
                    <Spinner />
                  ) : configReloaded ? (
                    <Icon name="check" size={16} />
                  ) : (
                    <Icon name="sync" size={16} />
                  )}
                  {configReloaded
                    ? isZh ? "已刷新" : "Reloaded"
                    : isZh ? "刷新配置" : "Reload Config"}
                </Button>
              )}
            </div>
          ) : undefined
        }
      />
      {createDialogTab && (
        <CreateGroupDialog
          server={props.server}
          initialTab={createDialogTab}
          providers={providers}
          groups={groups.data.groups}
          isZh={isZh}
          onClose={() => setCreateDialogTab(null)}
          onSubscriptionChanged={handleSubscriptionChanged}
          onChainChanged={handleChainChanged}
        />
      )}
      {addNodesTarget && (
        <AddNodesDialog
          server={props.server}
          targetGroup={addNodesTarget.group}
          targetDisplayName={addNodesTarget.displayName}
          isCustomGroup={addNodesTarget.isCustom}
          groups={groups.data.groups}
          isZh={isZh}
          onClose={() => setAddNodesTarget(null)}
          onChanged={(res) => handleChainChanged(res)}
        />
      )}
      {deleteTarget && (
        <ConfirmDeleteDialog
          title={
            deleteTarget.kind === "subscription"
              ? isZh
                ? `删除机场订阅「${deleteTarget.name}」？`
                : `Delete subscription "${deleteTarget.name}"?`
              : deleteTarget.kind === "custom-group"
                ? isZh
                  ? `删除自定义分组「${deleteTarget.name}」？`
                  : `Delete custom group "${deleteTarget.name}"?`
                : isZh
                  ? `删除节点「${deleteTarget.tag}」？`
                  : `Delete node "${deleteTarget.tag}"?`
          }
          description={
            deleteTarget.kind === "subscription"
              ? isZh
                ? `将删除该机场订阅及其全部 ${deleteTarget.count} 个节点；如果当前链路正在使用该机场，将自动调整链路。`
                : `Removes this subscription and all ${deleteTarget.count} nodes.`
              : deleteTarget.kind === "custom-group"
                ? isZh
                  ? `将删除自定义分组「${deleteTarget.name}」及其独占节点（共 ${deleteTarget.count} 项）；如果当前链路正在使用，将自动调整链路。`
                  : `Removes custom group "${deleteTarget.name}" and its local nodes.`
                : deleteTarget.isAirport
                  ? isZh
                    ? `将从「${deleteTarget.groupDisplayName}」中移除该节点，并自动加入该订阅的排除列表，下次刷新订阅也不会恢复。`
                    : `Removes this node from "${deleteTarget.groupDisplayName}" and adds it to excludedNodes so future refreshes keep it excluded.`
                  : isZh
                    ? `将从「${deleteTarget.groupDisplayName}」中永久删除节点「${deleteTarget.tag}」，并同步更新配置文件。`
                    : `Permanently removes "${deleteTarget.tag}" from "${deleteTarget.groupDisplayName}".`
          }
          busy={deleteBusy}
          error={deleteError}
          isZh={isZh}
          onCancel={() => {
            setDeleteTarget(null);
            setDeleteError(null);
          }}
          onConfirm={() => void handleConfirmDelete()}
        />
      )}
      <StreamStates
        snapshot={groups}
        loaded={groups.data.loaded}
        empty={groups.data.groups.length === 0}
        emptyIcon="folder"
        emptyMessage={t("Empty groups")}
      />
      {(modeList.length > 1 || groups.data.groups.length > 0) && (
        <EgressControlCard
          modeList={modeList}
          currentMode={currentMode}
          onModeChange={(mode) => {
            setPendingMode(mode);
            api
              .setClashMode(mode)
              .then(() => {
                void flushDnsCache(props.server);
              })
              .catch((error: unknown) => {
                setPendingMode(null);
                showError(error);
              });
          }}
          groupsByTag={groupsByTag}
          providersByName={providersByName}
          detours={detours}
          chainState={chainState}
          chainSaving={chainSaving}
          onUpdateChain={(nextHops) => void handleUpdateChain(nextHops)}
          egressLoading={egressLoading}
          egressInfo={egressInfo}
          onRefreshEgress={() => setEgressNonce((n) => n + 1)}
          onSelectAirport={handleSelectAirport}
          onOpenStaticManager={() =>
            setAddNodesTarget({
              group: "StaticIP",
              displayName: isZh ? "静态 IP" : "Static IPs",
              isCustom: false,
            })
          }
          onOpenCreateGroup={() => setCreateDialogTab("custom")}
          dnsSettings={dnsSettings}
          dnsSaving={dnsSaving}
          dnsFlushing={dnsFlushing}
          dnsFlushed={dnsFlushed}
          onFlushDns={() => void handleFlushDns()}
          onApplyDns={(patch) => void handleApplyDns(patch)}
          inboundSettings={inboundSettings}
          inboundSaving={inboundSaving}
          onSwitchInbound={(mode) => void handleSwitchInbound(mode)}
          leakResult={leakResult}
          leakLoading={leakLoading}
          onCheckLeak={() => setLeakNonce((n) => n + 1)}
          onLocateNode={triggerLocate}
          isZh={isZh}
        />
      )}
      {visibleGroups.length > 0 && activeGroup && (
        <section className={styles.workspaceCard} aria-label={isZh ? "节点分组工作区" : "Proxy Groups Workspace"}>
          <div className={styles.workspaceTabs} role="tablist" aria-label={isZh ? "切换节点分组" : "Switch proxy group"}>
            {visibleGroups.map((group) => {
              const isStaticPool = group.tag === "StaticIP";
              const isCustomGroup = customGroupNameSet.has(group.tag);
              const isActive = group.tag === activeGroup.tag;
              const isInUse = activeGroupTagsInUse.has(group.tag);
              return (
                <button
                  key={group.tag}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={cx(styles.workspaceTab, isActive && styles.workspaceTabActive)}
                  onClick={() => selectGroupTab(group.tag)}
                >
                  <span
                    className={cx(
                      styles.workspaceTabIcon,
                      isStaticPool
                        ? styles.workspaceTabIconStatic
                        : isCustomGroup
                          ? styles.workspaceTabIconCustom
                          : styles.workspaceTabIconAirport,
                    )}
                    aria-hidden="true"
                  >
                    <Icon name={isStaticPool ? "router" : isCustomGroup ? "folder" : "hub"} size={14} />
                  </span>
                  <span className={styles.workspaceTabName}>
                    {isStaticPool ? (isZh ? "静态 IP" : "Static IPs") : group.tag}
                  </span>
                  <span className={styles.workspaceTabCount}>{group.items.length}</span>
                  {isInUse && (
                    <span
                      className={styles.workspaceTabLive}
                      title={isZh ? "当前链路使用中" : "Active in current route"}
                      aria-label={isZh ? "当前使用中" : "In use"}
                    />
                  )}
                </button>
              );
            })}
            <button
              type="button"
              className={styles.workspaceAddTab}
              disabled={refreshingTarget !== null || chainSaving || reloadingConfig}
              title={isZh ? "添加机场订阅或新建自定义分组" : "Add subscription or create custom group"}
              onClick={() => setCreateDialogTab("subscription")}
            >
              <Icon name="add" size={14} />
              <span>{isZh ? "新建分组" : "New Group"}</span>
            </button>
          </div>

          {(() => {
            const provider = providersByName.get(activeGroup.tag);
            const isStaticPool = activeGroup.tag === "StaticIP";
            const isCustomGroup = customGroupNameSet.has(activeGroup.tag);
            const groupDisplayName = isStaticPool ? (isZh ? "静态 IP" : "Static IPs") : activeGroup.tag;
            const canDeleteGroup =
              (isCustomGroup || (provider !== undefined && providers.length > 1)) &&
              !chainSaving &&
              refreshingTarget === null &&
              !reloadingConfig;
            return (
              <GroupPanel
                key={activeGroup.tag}
                group={activeGroup}
                displayName={isStaticPool ? groupDisplayName : undefined}
                roleBadge={
                  isStaticPool
                    ? { label: isZh ? "落地节点池" : "Static Pool", tone: "info" as const }
                    : isCustomGroup
                      ? { label: isZh ? "自定义分组" : "Custom Group", tone: "good" as const }
                      : null
                }
                detours={detours}
                staticServers={isStaticPool ? staticServersByTag : undefined}
                provider={provider}
                sortByDelay={globalSortByDelay}
                onToggleSort={toggleGlobalSort}
                locateTarget={
                  locateSignal && locateSignal.groupTag === activeGroup.tag
                    ? { nodeTag: locateSignal.nodeTag, nonce: locateSignal.nonce }
                    : null
                }
                refreshing={
                  refreshingTarget === activeGroup.tag ||
                  (refreshingTarget === "__all__" && provider !== undefined)
                }
                refreshDisabled={refreshingTarget !== null || reloadingConfig}
                onRefresh={provider ? () => void handleRefresh(activeGroup.tag) : undefined}
                onSelectOverride={isStaticPool ? handleSelectStaticNode : undefined}
                onDeleteNode={
                  activeGroup.items.length > 1
                    ? (nodeTag) => {
                        setDeleteError(null);
                        setDeleteTarget({
                          kind: "node",
                          group: activeGroup.tag,
                          groupDisplayName,
                          tag: nodeTag,
                          isAirport: provider !== undefined,
                        });
                      }
                    : undefined
                }
                extraAction={
                  <>
                    {(isStaticPool || isCustomGroup) && (
                      <Button
                        size="small"
                        disabled={chainSaving}
                        onClick={() =>
                          setAddNodesTarget({
                            group: activeGroup.tag,
                            displayName: groupDisplayName,
                            isCustom: isCustomGroup,
                          })
                        }
                      >
                        <Icon name="add" size={14} />
                        {isZh ? "添加节点" : "Add Node"}
                      </Button>
                    )}
                    {(isCustomGroup || provider !== undefined) && (
                      <Button
                        size="small"
                        variant="danger"
                        disabled={!canDeleteGroup}
                        title={
                          provider !== undefined && providers.length <= 1
                            ? isZh
                              ? "至少保留一个机场订阅"
                              : "Keep at least one subscription"
                            : undefined
                        }
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(
                            isCustomGroup
                              ? { kind: "custom-group", name: activeGroup.tag, count: activeGroup.items.length }
                              : { kind: "subscription", name: activeGroup.tag, count: activeGroup.items.length },
                          );
                        }}
                      >
                        <Icon name="delete" size={14} />
                        {isCustomGroup ? (isZh ? "删除分组" : "Delete Group") : isZh ? "删除机场" : "Delete Sub"}
                      </Button>
                    )}
                  </>
                }
              />
            );
          })()}
        </section>
      )}
    </div>
  );
}

function GroupPanel(props: {
  group: Group;
  displayName?: string;
  roleBadge?: { label: string; tone: "good" | "info" } | null;
  detours: Record<string, OutboundDetourInfo>;
  staticServers?: Record<string, string>;
  provider?: SubscriptionProvider;
  sortByDelay: boolean;
  onToggleSort: () => void;
  locateTarget: { nodeTag: string; nonce: number } | null;
  refreshing?: boolean;
  refreshDisabled?: boolean;
  onRefresh?: () => void;
  onSelectOverride?: (tag: string) => void;
  onDeleteNode?: (tag: string) => void;
  extraAction?: ReactNode;
}) {
  const api = useApi();
  const { t, language } = useI18n();
  const isZh = language.toLowerCase().startsWith("zh");
  const group = props.group;
  const provider = props.provider;
  const subClock = formatSubClock(provider?.updatedAt);
  const subTraffic = formatTrafficSummary(provider?.userinfo, isZh);
  const quotaUsage = getTrafficUsage(provider?.userinfo);
  const [searchQuery, setSearchQuery] = useState("");
  const [locatedNode, setLocatedNode] = useState<string | null>(null);
  const nodeElementsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const locateClearTimerRef = useRef<number | null>(null);
  const [testingNodes, setTestingNodes] = useState<Set<string>>(() => new Set());
  const [freshNodes, setFreshNodes] = useState<Set<string>>(() => new Set());
  const [testProgress, setTestProgress] = useState<{ done: number; total: number } | null>(null);
  const latestSigsRef = useRef<Map<string, string>>(new Map());
  const waitersRef = useRef<Map<string, Set<() => void>>>(new Map());
  const runTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const testing = testProgress !== null;
  const [selected, setPendingSelection] = usePendingValue(group.selected);

  const sortedItems = useMemo(
    () => (props.sortByDelay ? sortItemsByDelay(group.items) : group.items),
    [group.items, props.sortByDelay],
  );

  const displayItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return sortedItems;
    }
    return sortedItems.filter((item) => {
      const server = props.staticServers?.[item.tag] ?? "";
      return `${item.tag} ${item.type} ${server}`.toLowerCase().includes(q);
    });
  }, [sortedItems, searchQuery, props.staticServers]);

  const locateNode = (targetTag: string) => {
    if (!targetTag || !group.items.some((item) => item.tag === targetTag)) {
      return;
    }
    if (searchQuery) {
      setSearchQuery("");
    }
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const scrollAndHighlight = () => {
      const el = nodeElementsRef.current.get(targetTag);
      if (el) {
        el.scrollIntoView({
          behavior: reducedMotion ? "auto" : "smooth",
          block: "center",
        });
      }
      setLocatedNode(targetTag);
      if (locateClearTimerRef.current !== null) {
        window.clearTimeout(locateClearTimerRef.current);
      }
      locateClearTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          setLocatedNode(null);
        }
      }, 1900);
    };

    window.requestAnimationFrame(() => window.requestAnimationFrame(scrollAndHighlight));
  };

  const locateNodeRef = useRef(locateNode);
  locateNodeRef.current = locateNode;

  useEffect(() => {
    if (props.locateTarget) {
      locateNodeRef.current(props.locateTarget.nodeTag);
    }
  }, [props.locateTarget]);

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
    };
  }, []);

  useEffect(() => {
    const map = latestSigsRef.current;
    for (const item of group.items) {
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
  }, [group.items]);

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
        if (settled) {
          return;
        }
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

  const markNodeFinished = (tag: string, token: number) => {
    if (!mountedRef.current || runTokenRef.current !== token) {
      return;
    }
    setTestingNodes((prev) => {
      if (!prev.has(tag)) return prev;
      const next = new Set(prev);
      next.delete(tag);
      return next;
    });
    setTestProgress((prev) => (prev ? { ...prev, done: Math.min(prev.total, prev.done + 1) } : null));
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

  const runURLTest = (event: ReactMouseEvent) => {
    event.stopPropagation();
    if (testing) {
      runTokenRef.current += 1;
      for (const set of waitersRef.current.values()) {
        for (const fn of set) {
          fn();
        }
      }
      waitersRef.current.clear();
      setTestingNodes(new Set());
      setTestProgress(null);
      return;
    }

    const targets = displayItems.map((item) => item.tag);
    if (targets.length === 0) {
      return;
    }

    const token = ++runTokenRef.current;

    // For sing-box urltest groups (e.g., Nano, Hitun), leaf uRLTest calls are ignored by the kernel;
    // trigger group-level urltest and light up all nodes while tracking per-node stream updates in real time.
    if (group.type.toLowerCase() === "urltest") {
      const baselines = new Map<string, string>();
      for (const tag of targets) {
        baselines.set(tag, latestSigsRef.current.get(tag) ?? "");
      }
      setTestingNodes(new Set(targets));
      setTestProgress({ done: 0, total: targets.length });

      api.urlTest(group.tag).catch(showError);

      void Promise.all(
        targets.map(async (tag) => {
          await waitForNodeUpdate(tag, baselines.get(tag) ?? "", 8500, token);
          markNodeFinished(tag, token);
        }),
      ).then(() => {
        if (!mountedRef.current || runTokenRef.current !== token) {
          return;
        }
        setTestingNodes(new Set());
        setTestProgress(null);
      });
      return;
    }

    // For selector groups (StaticIP, Cony), run sliding-window per-node tests.
    const concurrency = targets.length <= 12 ? 1 : targets.length <= 35 ? 3 : 6;
    let cursor = 0;

    setTestingNodes(new Set());
    setTestProgress({ done: 0, total: targets.length });

    const worker = async () => {
      while (runTokenRef.current === token) {
        const idx = cursor++;
        if (idx >= targets.length) {
          return;
        }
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
          // Individual node timeout/error is handled via waitForNodeUpdate timeout.
        });

        await waitForNodeUpdate(tag, baseline, props.detours[tag] ? 7000 : 5500, token);
        markNodeFinished(tag, token);
      }
    };

    void Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker())).then(() => {
      if (!mountedRef.current || runTokenRef.current !== token) {
        return;
      }
      setTestingNodes(new Set());
      setTestProgress(null);
    });
  };

  const selectItem = (item: GroupItem) => {
    if (!group.selectable || item.tag === selected) {
      return;
    }
    if (props.onSelectOverride) {
      props.onSelectOverride(item.tag);
      return;
    }
    setPendingSelection(item.tag);
    api.selectOutbound(group.tag, item.tag).catch((error: unknown) => {
      setPendingSelection(null);
      showError(error);
    });
  };

  return (
    <div className={styles.workspaceBody} role="tabpanel">
      <div className={styles.workspaceToolbar}>
        <div className={styles.workspaceInfo}>
          <span className={styles.groupName}>{props.displayName ?? group.tag}</span>
          {props.roleBadge && <Badge tone={props.roleBadge.tone}>{props.roleBadge.label}</Badge>}
          <span className={styles.groupType}>{proxyDisplayType(group.type)}</span>
          {selected && (
            <button
              type="button"
              className={styles.selectedNode}
              title={isZh ? `点击定位当前节点：${selected}` : `Locate ${selected}`}
              onClick={() => locateNode(selected)}
            >
              <span className={styles.selectedDot} aria-hidden="true" />
              <span className={styles.selectedNodeText}>{selected}</span>
              <LocateIcon />
            </button>
          )}
          {testProgress && (
            <Badge tone="info">
              {isZh
                ? `测速中 ${testProgress.done}/${testProgress.total}`
                : `Testing ${testProgress.done}/${testProgress.total}`}
            </Badge>
          )}
          {provider && (subClock || subTraffic) && (
            <span className={styles.quotaWrap}>
              <span className={styles.subMeta}>
                {[subClock ? (isZh ? `更新 ${subClock}` : `upd ${subClock}`) : "", subTraffic ?? ""]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {quotaUsage && (
                <span className={styles.quotaBar} aria-hidden="true">
                  <span
                    className={cx(styles.quotaFill, styles[quotaUsage.tone])}
                    style={{ width: `${quotaUsage.percent}%` }}
                  />
                </span>
              )}
            </span>
          )}
        </div>

        <div className={styles.workspaceControls}>
          <div className={styles.workspaceSearchWrap}>
            <span className={styles.workspaceSearchIcon} aria-hidden="true">
              <Icon name="search" size={14} />
            </span>
            <input
              type="search"
              className={styles.workspaceSearchInput}
              value={searchQuery}
              placeholder={isZh ? "筛选当前分组节点..." : "Filter nodes..."}
              aria-label={isZh ? "筛选当前分组节点" : "Filter nodes in current group"}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          {props.extraAction}
          {provider && (
            <Button
              size="small"
              disabled={props.refreshDisabled}
              title={isZh ? `更新 ${group.tag} 订阅` : `Update ${group.tag} subscription`}
              onClick={() => props.onRefresh?.()}
            >
              {props.refreshing ? <Spinner /> : <Icon name="sync" size={14} />}
              {isZh ? "更新订阅" : "Update"}
            </Button>
          )}
          <Button
            size="small"
            disabled={!selected}
            title={
              selected
                ? isZh
                  ? `定位当前分组正在使用的节点：${selected}`
                  : `Locate active node in ${group.tag}: ${selected}`
                : isZh
                  ? "当前分组暂无选中节点"
                  : "No active node in this group"
            }
            onClick={() => {
              if (selected) {
                locateNode(selected);
              }
            }}
          >
            <LocateIcon />
            {isZh ? "定位当前" : "Locate"}
          </Button>
          <Button
            size="small"
            variant={props.sortByDelay ? "primary" : undefined}
            title={
              props.sortByDelay
                ? isZh
                  ? "已按最快排序（点击恢复默认顺序）"
                  : "Sorted by fastest (click for default)"
                : isZh
                  ? "按最快延迟排序"
                  : "Sort by fastest latency"
            }
            onClick={props.onToggleSort}
          >
            <Icon name="swap_vert" size={15} />
            {isZh ? (props.sortByDelay ? "已按最快" : "按最快") : props.sortByDelay ? "Fastest" : "Sort"}
          </Button>
          <Button
            size="small"
            variant={testing ? "danger" : undefined}
            title={testing ? (isZh ? "停止测速" : "Stop test") : t("URL test")}
            onClick={runURLTest}
          >
            {testing ? <Spinner /> : <Icon name="speed" size={15} />}
            {testing ? (isZh ? "停止" : "Stop") : isZh ? "测速" : "Test"}
          </Button>
        </div>
      </div>

      {testProgress && (
        <div className={styles.testProgressTrack} aria-hidden="true">
          <span
            className={styles.testProgressFill}
            style={{ width: `${Math.round((testProgress.done / Math.max(1, testProgress.total)) * 100)}%` }}
          />
        </div>
      )}

      {displayItems.length === 0 ? (
        <div className={styles.workspaceEmpty}>
          <span>{isZh ? "没有匹配的节点" : "No matching nodes"}</span>
          {searchQuery && (
            <Button size="small" onClick={() => setSearchQuery("")}>
              {isZh ? "清空筛选" : "Clear filter"}
            </Button>
          )}
        </div>
      ) : (
        <div className={styles.groupItems}>
          {displayItems.map((item) => (
            <GroupItemCard
              key={item.tag}
              item={item}
              detourInfo={props.detours[item.tag]}
              serverAddress={props.staticServers?.[item.tag]}
              selected={item.tag === selected}
              located={locatedNode === item.tag}
              groupTesting={testingNodes.has(item.tag)}
              groupFresh={freshNodes.has(item.tag)}
              buttonRef={(el) => {
                if (el) {
                  nodeElementsRef.current.set(item.tag, el);
                } else {
                  nodeElementsRef.current.delete(item.tag);
                }
              }}
              onSelect={() => selectItem(item)}
              onDelete={props.onDeleteNode ? () => props.onDeleteNode?.(item.tag) : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function GroupItemCard(props: {
  item: GroupItem;
  detourInfo?: OutboundDetourInfo;
  serverAddress?: string;
  selected: boolean;
  located?: boolean;
  groupTesting?: boolean;
  groupFresh?: boolean;
  buttonRef?: (el: HTMLButtonElement | null) => void;
  onSelect: () => void;
  onDelete?: () => void;
}) {
  const api = useApi();
  const { t, language } = useI18n();
  const isZh = language.toLowerCase().startsWith("zh");
  const item = props.item;
  const displayServer = props.serverAddress || props.detourInfo?.server || "";
  const [localTesting, setLocalTesting] = useState(false);
  const [localFresh, setLocalFresh] = useState(false);
  const testingBaseline = useRef<string | null>(null);
  const testingStartedAt = useRef<number>(0);
  const itemTestSig = `${item.urlTestTime}:${item.urlTestDelay}`;

  useEffect(() => {
    if (!localTesting) {
      return;
    }
    const elapsed = Date.now() - testingStartedAt.current;
    if (testingBaseline.current !== null && itemTestSig !== testingBaseline.current) {
      const remaining = Math.max(0, 320 - elapsed);
      const timer = window.setTimeout(() => {
        testingBaseline.current = null;
        setLocalTesting(false);
        setLocalFresh(true);
      }, remaining);
      return () => window.clearTimeout(timer);
    }
    const remainingMax = Math.max(0, 10000 - elapsed);
    const timeout = window.setTimeout(() => {
      testingBaseline.current = null;
      setLocalTesting(false);
    }, remainingMax);
    return () => window.clearTimeout(timeout);
  }, [localTesting, itemTestSig]);

  useEffect(() => {
    if (!localFresh) {
      return;
    }
    const timer = window.setTimeout(() => setLocalFresh(false), 750);
    return () => window.clearTimeout(timer);
  }, [localFresh]);

  const runItemURLTest = () => {
    if (localTesting || props.groupTesting) {
      return;
    }
    testingBaseline.current = itemTestSig;
    testingStartedAt.current = Date.now();
    setLocalFresh(false);
    setLocalTesting(true);
    api.urlTest(item.tag).catch((error: unknown) => {
      testingBaseline.current = null;
      setLocalTesting(false);
      showError(error);
    });
  };

  const isTesting = localTesting || Boolean(props.groupTesting);
  const isFresh = !isTesting && (localFresh || Boolean(props.groupFresh));

  const tooltip = displayServer ? `${item.tag} (${displayServer})` : item.tag;
  const menu = useContextMenu(
    <>
      <div className={styles.itemMenuTag}>{item.tag}</div>
      <MenuItem icon="speed" onSelect={runItemURLTest}>
        {t("URL test")}
      </MenuItem>
      {props.onDelete && (
        <MenuItem icon="delete" danger onSelect={props.onDelete}>
          {isZh ? "删除节点" : "Delete Node"}
        </MenuItem>
      )}
    </>,
  );

  return (
    <>
      <div className={styles.groupItemWrap}>
        <button
          ref={props.buttonRef}
          type="button"
          className={cx(
            styles.groupItem,
            props.selected && styles.selected,
            props.located && styles.groupItemLocated,
            isTesting && styles.groupItemTesting,
            isFresh && styles.groupItemFresh,
          )}
          title={tooltip}
          onClick={props.onSelect}
          {...menu.triggerProps}
        >
          <span className={styles.itemTag}>{item.tag}</span>
          {displayServer && <span className={styles.itemChain}>{displayServer}</span>}
          <span className={styles.itemMeta}>
            <span className={styles.itemType}>{proxyDisplayType(item.type)}</span>
            {isTesting ? (
              <span className={styles.testingChip}>
                <Spinner />
                <span>{isZh ? "测速中" : "Testing"}</span>
              </span>
            ) : (
              item.urlTestDelay > 0 && (
                <span
                  className={cx(
                    styles.delayChip,
                    styles[urlTestDelayTone(item.urlTestDelay)],
                    isFresh && styles.delayChipPop,
                  )}
                >
                  {item.urlTestDelay}ms
                </span>
              )
            )}
          </span>
        </button>
        {props.onDelete && (
          <button
            type="button"
            className={styles.itemDeleteBtn}
            title={isZh ? `删除节点：${item.tag}` : `Delete ${item.tag}`}
            aria-label={isZh ? `删除节点 ${item.tag}` : `Delete node ${item.tag}`}
            onClick={props.onDelete}
          >
            <Icon name="delete" size={13} />
          </button>
        )}
      </div>
      {menu.element}
    </>
  );
}

