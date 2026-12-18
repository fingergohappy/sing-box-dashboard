import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import type { Server } from "../api/config";
import { proxyDisplayType, urlTestDelayTone } from "../api/format";
import { useStream } from "../api/stream";
import {
  addSubscription,
  countryCodeToFlag,
  deleteSubscription,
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
  updateDnsSettings,
  updateInboundMode,
  type AddSubscriptionPayload,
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
  Card,
  Dialog,
  Field,
  IconButton,
  MenuItem,
  Spinner,
  Toggle,
  useContextMenu,
} from "../components/ui";
import type { Group, GroupItem } from "../gen/daemon/started_service_pb";
import { loadStoredString, saveStoredString } from "../lib/storage";
import styles from "./GroupsView.module.css";
import { cx } from "../lib/cx";

const LAST_CHAINED_KEY = "lastChainedOutbound";
const SORT_BY_DELAY_KEY = "groupsSortByDelay";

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

function isEntryChained(
  entryTag: string,
  groupsByTag: Map<string, Group>,
  detours: Record<string, OutboundDetourInfo>,
): boolean {
  if (!groupsByTag.has(entryTag)) {
    return false;
  }
  const { leaf } = resolveLeaf(entryTag, groupsByTag);
  return Boolean(detours[leaf]?.detour);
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
  detours: Record<string, OutboundDetourInfo>;
  egressLoading: boolean;
  egressInfo: EgressInfo | null;
  onRefreshEgress: () => void;
  onSelectAirport: (tag: string) => void;
  onSelectLanding: (tag: string) => void;
  onToggleChain: (enable: boolean) => void;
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
  const { groupsByTag, detours, isZh } = props;
  const normalized = props.currentMode.toLowerCase();
  const proxyGroup = groupsByTag.get("Proxy");
  const aiGroup = groupsByTag.get("AI");

  const airportOptions = proxyGroup?.items ?? [];
  const chainedOptions = (aiGroup?.items ?? []).filter((item) => Boolean(detours[item.tag]?.detour));
  const selectedAirport = proxyGroup?.selected || airportOptions[0]?.tag || "";
  const airportResolved = selectedAirport ? resolveLeaf(selectedAirport, groupsByTag) : { path: [], leaf: "" };
  const airportLeaf = airportResolved.leaf;
  const airportLeafGroup =
    airportResolved.path.length >= 2 ? airportResolved.path[airportResolved.path.length - 2] : selectedAirport;
  const isChainEnabled = aiGroup !== undefined && Boolean(detours[aiGroup.selected]?.detour);
  const selectedLanding = isChainEnabled ? aiGroup.selected : "";
  const landingServer = selectedLanding ? detours[selectedLanding]?.server : undefined;
  const directAirportTag = !isChainEnabled && aiGroup ? aiGroup.selected : selectedAirport;
  const directAirportResolved = directAirportTag ? resolveLeaf(directAirportTag, groupsByTag) : { path: [], leaf: "" };
  const directAirportLeaf = directAirportResolved.leaf;
  const directAirportLeafGroup =
    directAirportResolved.path.length >= 2
      ? directAirportResolved.path[directAirportResolved.path.length - 2]
      : directAirportTag;

  const canToggleChain = normalized !== "direct" && chainedOptions.length > 0 && airportOptions.length > 0;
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
            {normalized !== "direct" && (
              <Badge tone={isChainEnabled ? "accent" : "neutral"}>
                {isChainEnabled ? (isZh ? "链式 A→B" : "Chain A→B") : isZh ? "单跳" : "Single-Hop"}
              </Badge>
            )}
            {props.dnsSettings?.fakeipEnabled &&
              props.inboundSettings?.mode === "tun" &&
              normalized !== "direct" && (
                <Badge tone="good">{isZh ? "隐身零泄露" : "Zero-Leak"}</Badge>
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
        {canToggleChain && (
          <div className={styles.controlGroup}>
            <span className={styles.controlLabel}>{isZh ? "链路方式" : "Path"}</span>
            <AdaptiveSegmented
              options={[
                { value: "chain", label: isZh ? "链式代理 (A→B)" : "Chain (A→B)" },
                { value: "single", label: isZh ? "单跳机场" : "Single-Hop" },
              ]}
              value={isChainEnabled ? "chain" : "single"}
              onChange={(val) => props.onToggleChain(val === "chain")}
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
            <FlowConnector active />
            {isChainEnabled ? (
              <>
                <div className={cx(styles.flowBox, styles.flowBoxTransit)}>
                  <div className={styles.flowBoxKind}>{isZh ? "HOP A · 前置中转" : "HOP A · RELAY"}</div>
                  <select
                    className={styles.hopSelect}
                    aria-label={isZh ? "选择前置中转机场" : "Select relay airport"}
                    value={selectedAirport}
                    onChange={(e) => props.onSelectAirport(e.target.value)}
                  >
                    {airportOptions.map((item) => (
                      <option key={item.tag} value={item.tag}>
                        {item.tag}
                      </option>
                    ))}
                  </select>
                  {airportLeaf && airportLeaf !== selectedAirport && (
                    <button
                      type="button"
                      className={styles.hopSubBtn}
                      title={isZh ? `点击定位：${airportLeaf}` : `Locate ${airportLeaf}`}
                      onClick={() => props.onLocateNode(airportLeafGroup, airportLeaf)}
                    >
                      {airportLeaf}
                    </button>
                  )}
                </div>
                <FlowConnector active />
                <div className={cx(styles.flowBox, styles.flowBoxLanding)}>
                  <div className={styles.flowBoxKind}>{isZh ? "HOP B · 落地节点" : "HOP B · LANDING"}</div>
                  <select
                    className={styles.hopSelect}
                    aria-label={isZh ? "选择链式落地节点" : "Select landing node"}
                    value={selectedLanding}
                    onChange={(e) => props.onSelectLanding(e.target.value)}
                  >
                    {chainedOptions.map((item) => (
                      <option key={item.tag} value={item.tag}>
                        {item.tag}
                      </option>
                    ))}
                  </select>
                  {landingServer && <div className={styles.flowBoxSub}>{landingServer}</div>}
                </div>
              </>
            ) : (
              <div className={cx(styles.flowBox, styles.flowBoxLanding)}>
                <div className={styles.flowBoxKind}>{isZh ? "AIRPORT · 单跳出口" : "AIRPORT EXIT"}</div>
                <select
                  className={styles.hopSelect}
                  aria-label={isZh ? "选择出口机场" : "Select exit airport"}
                  value={directAirportTag}
                  onChange={(e) => props.onSelectAirport(e.target.value)}
                >
                  {airportOptions.map((item) => (
                    <option key={item.tag} value={item.tag}>
                      {item.tag}
                    </option>
                  ))}
                </select>
                {directAirportLeaf && directAirportLeaf !== directAirportTag && (
                  <button
                    type="button"
                    className={styles.hopSubBtn}
                    title={isZh ? `点击定位：${directAirportLeaf}` : `Locate ${directAirportLeaf}`}
                    onClick={() => props.onLocateNode(directAirportLeafGroup, directAirportLeaf)}
                  >
                    {directAirportLeaf}
                  </button>
                )}
              </div>
            )}
            <FlowConnector active />
            <EgressIpBox
              label={isZh ? "EXIT · 实测出口 IP" : "EXIT · LIVE IP"}
              loading={props.egressLoading}
              info={props.egressInfo}
              fallbackIp={landingServer}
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
                <div className={cx(styles.flowBox, styles.flowBoxLanding)}>
                  <div className={styles.flowBoxKind}>{isZh ? "HOP A · 机场出口" : "AIRPORT"}</div>
                  <select
                    className={styles.hopSelect}
                    aria-label={isZh ? "选择海外机场" : "Select overseas airport"}
                    value={selectedAirport}
                    onChange={(e) => props.onSelectAirport(e.target.value)}
                  >
                    {airportOptions.map((item) => (
                      <option key={item.tag} value={item.tag}>
                        {item.tag}
                      </option>
                    ))}
                  </select>
                  {airportLeaf && airportLeaf !== selectedAirport && (
                    <button
                      type="button"
                      className={styles.hopSubBtn}
                      title={isZh ? `点击定位：${airportLeaf}` : `Locate ${airportLeaf}`}
                      onClick={() => props.onLocateNode(airportLeafGroup, airportLeaf)}
                    >
                      {airportLeaf}
                    </button>
                  )}
                </div>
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
                  <div className={styles.flowBoxKind}>{isZh ? "RULE · AI 专线" : "AI DOMAINS"}</div>
                  <div className={styles.flowBoxMain}>{isZh ? "本机" : "Local"}</div>
                </div>
                <FlowConnector active />
                {isChainEnabled ? (
                  <>
                    <div className={cx(styles.flowBox, styles.flowBoxTransit)}>
                      <div className={styles.flowBoxKind}>{isZh ? "HOP A · 前置中转" : "HOP A · RELAY"}</div>
                      <div className={styles.flowBoxMain}>{selectedAirport}</div>
                      {airportLeaf && airportLeaf !== selectedAirport && (
                        <div className={styles.flowBoxSub} title={airportLeaf}>
                          {airportLeaf}
                        </div>
                      )}
                    </div>
                    <FlowConnector active />
                    <div className={cx(styles.flowBox, styles.flowBoxLanding)}>
                      <div className={styles.flowBoxKind}>{isZh ? "HOP B · AI 落地" : "HOP B · AI EXIT"}</div>
                      <select
                        className={styles.hopSelect}
                        aria-label={isZh ? "选择 AI 落地节点" : "Select AI landing node"}
                        value={selectedLanding}
                        onChange={(e) => props.onSelectLanding(e.target.value)}
                      >
                        {chainedOptions.map((item) => (
                          <option key={item.tag} value={item.tag}>
                            {item.tag}
                          </option>
                        ))}
                      </select>
                      {landingServer && <div className={styles.flowBoxSub}>{landingServer}</div>}
                    </div>
                    <FlowConnector active />
                    <div className={cx(styles.flowBox, styles.flowBoxExit)}>
                      <div className={styles.flowBoxKind}>{isZh ? "EXIT · AI 出口 IP" : "AI EXIT IP"}</div>
                      <div className={styles.flowBoxMain}>
                        <span className={styles.ipValue}>{landingServer || selectedLanding}</span>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className={cx(styles.flowBox, styles.flowBoxLanding)}>
                      <div className={styles.flowBoxKind}>{isZh ? "AIRPORT · 直出" : "AIRPORT"}</div>
                      <div className={styles.flowBoxMain}>{directAirportTag}</div>
                      {directAirportLeaf && directAirportLeaf !== directAirportTag && (
                        <div className={styles.flowBoxSub} title={directAirportLeaf}>
                          {directAirportLeaf}
                        </div>
                      )}
                    </div>
                    <FlowConnector active />
                    <div className={cx(styles.flowBox, styles.flowBoxDirect)}>
                      <div className={styles.flowBoxKind}>{isZh ? "EXIT · 出口" : "EXIT"}</div>
                      <div className={styles.flowBoxMain}>{isZh ? "同海外出口 IP" : "Same as Overseas"}</div>
                    </div>
                  </>
                )}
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
                          ? `全局真实 IP：DoH ${props.dnsSettings.remoteDns} 经 ${isChainEnabled ? selectedLanding : directAirportTag} 出口解析。`
                          : `Global Real-IP: DoH ${props.dnsSettings.remoteDns} via ${isChainEnabled ? selectedLanding : directAirportTag} exit.`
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
  const [globalSortEpoch, setGlobalSortEpoch] = useState(0);
  const [locateSignal, setLocateSignal] = useState<{
    groupTag: string;
    nodeTag: string;
    nonce: number;
  } | null>(null);
  const [subDialogOpen, setSubDialogOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSubscriptionStatus(props.server, controller.signal).then((status) => {
      if (status && !controller.signal.aborted) {
        setProviders(status.providers);
        setDetours(status.detours ?? {});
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

  const aiSelected = groupsByTag.get("AI")?.selected ?? "";
  useEffect(() => {
    if (aiSelected && detours[aiSelected]?.detour) {
      saveStoredString(LAST_CHAINED_KEY, aiSelected);
    }
  }, [aiSelected, detours]);

  const routeFingerprint = useMemo(() => {
    const proxySel = groupsByTag.get("Proxy")?.selected ?? "";
    const proxyLeaf = proxySel ? resolveLeaf(proxySel, groupsByTag).leaf : "";
    const aiLeaf = aiSelected ? resolveLeaf(aiSelected, groupsByTag).leaf : "";
    return `${normalizedMode}|${proxySel}:${proxyLeaf}|${aiSelected}:${aiLeaf}`;
  }, [normalizedMode, groupsByTag, aiSelected]);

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
    const aiGroup = groupsByTag.get("AI");
    if (aiGroup && !aiChained && aiGroup.items.some((item) => item.tag === tag) && aiGroup.selected !== tag) {
      api.selectOutbound("AI", tag).catch(showError);
    }
  };

  const handleSelectLanding = (tag: string) => {
    saveStoredString(LAST_CHAINED_KEY, tag);
    api.selectOutbound("AI", tag).catch(showError);
  };

  const handleToggleChain = (enable: boolean) => {
    const aiGroup = groupsByTag.get("AI");
    if (!aiGroup) {
      return;
    }
    if (enable) {
      const chained = aiGroup.items.filter((item) => Boolean(detours[item.tag]?.detour));
      const remembered = loadStoredString(LAST_CHAINED_KEY);
      const target =
        (remembered && chained.some((item) => item.tag === remembered) ? remembered : chained[0]?.tag) ?? "";
      if (target) {
        api.selectOutbound("AI", target).catch(showError);
      }
      return;
    }
    const proxySelected = groupsByTag.get("Proxy")?.selected;
    const airports = groupsByTag.get("Proxy")?.items ?? [];
    const target =
      (proxySelected && aiGroup.items.some((item) => item.tag === proxySelected)
        ? proxySelected
        : airports.find((item) => aiGroup.items.some((aiItem) => aiItem.tag === item.tag))?.tag) ?? "";
    if (target) {
      api.selectOutbound("AI", target).catch(showError);
    }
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
    api.reconnectNow();
    setEgressNonce((n) => n + 1);
  };

  const toggleGlobalSort = () => {
    const next = !globalSortByDelay;
    setGlobalSortByDelay(next);
    setGlobalSortEpoch((n) => n + 1);
    saveStoredString(SORT_BY_DELAY_KEY, next ? "1" : "0");
  };

  const triggerLocate = (groupTag: string, nodeTag: string) => {
    if (!groupTag || !nodeTag) {
      return;
    }
    setLocateSignal((prev) => ({
      groupTag,
      nodeTag,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  const handleLocateCurrentActive = () => {
    if (normalizedMode === "global") {
      const aiGroup = groupsByTag.get("AI");
      if (aiGroup?.selected) {
        if (aiChained) {
          triggerLocate("AI", aiGroup.selected);
          return;
        }
        const resolved = resolveLeaf("AI", groupsByTag);
        if (resolved.path.length >= 2) {
          triggerLocate(resolved.path[resolved.path.length - 2], resolved.leaf);
          return;
        }
      }
    } else if (normalizedMode === "rule") {
      const resolved = resolveLeaf("Proxy", groupsByTag);
      if (resolved.path.length >= 2) {
        triggerLocate(resolved.path[resolved.path.length - 2], resolved.leaf);
        return;
      }
    }
    const first = groups.data.groups.find((g) => Boolean(g.selected));
    if (first?.selected) {
      triggerLocate(first.tag, first.selected);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title={t("Groups")}
        actions={
          groups.data.groups.length > 0 ? (
            <div className={styles.headerActions}>
              <Button
                size="small"
                title={isZh ? "展开并滚动定位到当前正在使用的节点" : "Locate currently active node"}
                onClick={handleLocateCurrentActive}
              >
                <LocateIcon />
                {isZh ? "定位当前" : "Locate"}
              </Button>
              <Button
                size="small"
                variant={globalSortByDelay ? "primary" : undefined}
                title={isZh ? "按测速延迟从快到慢排序所有分组" : "Sort all groups by fastest latency"}
                onClick={toggleGlobalSort}
              >
                <Icon name="swap_vert" size={16} />
                {isZh
                  ? globalSortByDelay
                    ? "已按最快排序"
                    : "按最快排序"
                  : globalSortByDelay
                    ? "Fastest"
                    : "Sort Fastest"}
              </Button>
              {providers.length > 0 && (
                <>
                  <Button
                    size="small"
                    disabled={refreshingTarget !== null}
                    onClick={() => setSubDialogOpen(true)}
                  >
                    <Icon name="add" size={16} />
                    {isZh ? "添加订阅" : "Add Sub"}
                  </Button>
                  <Button
                    size="small"
                    disabled={refreshingTarget !== null}
                    onClick={() => void handleRefresh()}
                  >
                    {refreshingTarget === "__all__" ? <Spinner /> : <Icon name="sync" size={16} />}
                    {isZh ? "全部更新" : "Update All"}
                  </Button>
                </>
              )}
            </div>
          ) : undefined
        }
      />
      {subDialogOpen && (
        <ManageSubscriptionsDialog
          server={props.server}
          providers={providers}
          isZh={isZh}
          onClose={() => setSubDialogOpen(false)}
          onChanged={handleSubscriptionChanged}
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
          detours={detours}
          egressLoading={egressLoading}
          egressInfo={egressInfo}
          onRefreshEgress={() => setEgressNonce((n) => n + 1)}
          onSelectAirport={handleSelectAirport}
          onSelectLanding={handleSelectLanding}
          onToggleChain={handleToggleChain}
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
            isCore={group.tag === "Proxy" || group.tag === "AI"}
            roleBadge={roleBadge}
            detours={detours}
            provider={provider}
            defaultSortByDelay={globalSortByDelay}
            sortSyncEpoch={globalSortEpoch}
            locateTarget={
              locateSignal && locateSignal.groupTag === group.tag
                ? { nodeTag: locateSignal.nodeTag, nonce: locateSignal.nonce }
                : null
            }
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
  isCore?: boolean;
  roleBadge?: { label: string; tone: "good" | "info" } | null;
  detours: Record<string, OutboundDetourInfo>;
  provider?: SubscriptionProvider;
  defaultSortByDelay: boolean;
  sortSyncEpoch: number;
  locateTarget: { nodeTag: string; nonce: number } | null;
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
  const quotaUsage = getTrafficUsage(provider?.userinfo);
  const [sortByDelay, setSortByDelay] = useState(props.defaultSortByDelay);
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
  const [expanded, setExpandOverride] = usePendingValue(group.isExpand);
  const [selected, setPendingSelection] = usePendingValue(group.selected);
  const itemsPanel = useRef<HTMLDivElement>(null);
  const [itemsMounted, setItemsMounted] = useState(expanded);
  if (expanded && !itemsMounted) {
    setItemsMounted(true);
  }

  const displayItems = useMemo(
    () => (sortByDelay ? sortItemsByDelay(group.items) : group.items),
    [group.items, sortByDelay],
  );

  useEffect(() => {
    if (props.sortSyncEpoch > 0) {
      setSortByDelay(props.defaultSortByDelay);
    }
  }, [props.sortSyncEpoch, props.defaultSortByDelay]);

  const locateNode = (targetTag: string) => {
    if (!targetTag || !group.items.some((item) => item.tag === targetTag)) {
      return;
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

    if (!expanded) {
      setExpandOverride(true);
      api.setGroupExpand(group.tag, true).catch(() => setExpandOverride(null));
      window.setTimeout(scrollAndHighlight, 290);
    } else {
      window.requestAnimationFrame(scrollAndHighlight);
    }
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
        const remaining = Math.max(0, 220 - elapsed);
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
      }
    };

    void Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker())).then(() => {
      if (!mountedRef.current || runTokenRef.current !== token) {
        return;
      }
      if (group.type.toLowerCase() === "urltest") {
        api.urlTest(group.tag).catch(() => {});
      }
      setTestingNodes(new Set());
      setTestProgress(null);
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
    <div className={cx(styles.groupCard, props.isCore && styles.groupCardCore, itemsMounted && styles.expanded)}>
      <Card
        title={
          <span className={styles.groupTitle}>
            <span className={styles.groupName}>{group.tag}</span>
            {props.roleBadge && <Badge tone={props.roleBadge.tone}>{props.roleBadge.label}</Badge>}
            {testProgress && (
              <Badge tone="info">
                {isZh
                  ? `测速中 ${testProgress.done}/${testProgress.total}`
                  : `Testing ${testProgress.done}/${testProgress.total}`}
              </Badge>
            )}
            <span className={styles.groupType}>{proxyDisplayType(group.type)}</span>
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
          </span>
        }
        actions={
          <>
            {selected && (
              <button
                type="button"
                className={styles.selectedNode}
                title={isZh ? `点击定位当前节点：${selected}` : `Locate ${selected}`}
                onClick={(event) => {
                  event.stopPropagation();
                  locateNode(selected);
                }}
              >
                <span className={styles.selectedDot} aria-hidden="true" />
                <span className={styles.selectedNodeText}>{selected}</span>
                <LocateIcon />
              </button>
            )}
            <Badge>{group.items.length}</Badge>
            <IconButton
              className={styles.groupTest}
              active={sortByDelay}
              title={
                sortByDelay
                  ? isZh
                    ? "已按最快排序（点击恢复默认顺序）"
                    : "Sorted by fastest (click for default order)"
                  : isZh
                    ? "按最快延迟排序"
                    : "Sort by fastest latency"
              }
              onClick={(event) => {
                event.stopPropagation();
                setSortByDelay((prev) => !prev);
              }}
            >
              <Icon name="swap_vert" />
            </IconButton>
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
              title={testing ? (isZh ? "停止测速" : "Stop test") : t("URL test")}
              onClick={runURLTest}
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
        {testProgress && (
          <div className={styles.testProgressTrack} aria-hidden="true">
            <span
              className={styles.testProgressFill}
              style={{ width: `${Math.round((testProgress.done / Math.max(1, testProgress.total)) * 100)}%` }}
            />
          </div>
        )}
        <div className={styles.groupPanel} inert={expanded}>
          <button
            type="button"
            className={styles.groupDots}
            aria-label={t("Expand")}
            onClick={toggleExpand}
          >
            {displayItems.map((item) => {
              const tone = item.urlTestDelay > 0 ? urlTestDelayTone(item.urlTestDelay) : "";
              return (
                <span
                  key={item.tag}
                  className={cx(
                    styles.groupDot,
                    styles[tone],
                    item.tag === selected && styles.selected,
                    testingNodes.has(item.tag) && styles.dotTesting,
                    freshNodes.has(item.tag) && styles.dotFresh,
                  )}
                  title={`${item.tag}${item.urlTestDelay > 0 ? ` (${item.urlTestDelay}ms)` : ""}`}
                />
              );
            })}
          </button>
        </div>
        <div ref={itemsPanel} className={styles.groupPanel} inert={!expanded}>
          <div className={styles.groupItems}>
            {itemsMounted && displayItems.map((item) => (
              <GroupItemCard
                key={item.tag}
                item={item}
                detourInfo={props.detours[item.tag]}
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
  located?: boolean;
  groupTesting?: boolean;
  groupFresh?: boolean;
  buttonRef?: (el: HTMLButtonElement | null) => void;
  onSelect: () => void;
}) {
  const api = useApi();
  const { t, language } = useI18n();
  const isZh = language.toLowerCase().startsWith("zh");
  const item = props.item;
  const detourInfo = props.detourInfo;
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
        {detourInfo && (
          <span className={styles.itemChain}>
            {isZh ? `↳ 经 ${detourInfo.detour}` : `↳ via ${detourInfo.detour}`}
            {detourInfo.server ? ` · ${detourInfo.server}` : ""}
          </span>
        )}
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
      {menu.element}
    </>
  );
}

function ManageSubscriptionsDialog(props: {
  server: Server;
  providers: SubscriptionProvider[];
  isZh: boolean;
  onClose: () => void;
  onChanged: (res: SubscriptionRefreshResponse) => void;
}) {
  const { isZh, providers } = props;
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [subType, setSubType] = useState<"urltest" | "selector">("urltest");
  const [filterJunk, setFilterJunk] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [deletingName, setDeletingName] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const busy = submitting || deletingName !== null;

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName) {
      setErrorMsg(isZh ? "请输入机场名称" : "Please enter a subscription name");
      return;
    }
    if (!/^https?:\/\//i.test(trimmedUrl)) {
      setErrorMsg(isZh ? "订阅链接需以 http:// 或 https:// 开头" : "URL must start with http:// or https://");
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    try {
      const payload: AddSubscriptionPayload = {
        name: trimmedName,
        url: trimmedUrl,
        type: subType,
        filterJunk,
        filterIpv6Only: filterJunk,
      };
      const res = await addSubscription(props.server, payload);
      props.onChanged(res);
      props.onClose();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (targetName: string) => {
    if (busy) {
      return;
    }
    if (confirmDelete !== targetName) {
      setConfirmDelete(targetName);
      return;
    }
    setErrorMsg(null);
    setDeletingName(targetName);
    try {
      const res = await deleteSubscription(props.server, targetName);
      setConfirmDelete(null);
      props.onChanged(res);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setDeletingName(null);
    }
  };

  return (
    <Dialog onClose={() => !busy && props.onClose()} className={styles.subDialog}>
      <div className={styles.subDialogHead}>
        <h3>{isZh ? "添加 / 管理订阅" : "Add / Manage Subscriptions"}</h3>
        <IconButton
          aria-label={isZh ? "关闭" : "Close"}
          disabled={busy}
          onClick={props.onClose}
        >
          <Icon name="close" size={18} />
        </IconButton>
      </div>
      <p className={styles.subDialogHint}>
        {isZh
          ? "粘贴任意机场订阅链接（支持 Clash YAML / V2Ray / Base64 / sing-box），自动转换并同步到 Proxy 与 AI 组。"
          : "Paste any Clash YAML, V2Ray/Base64 URI, or sing-box JSON subscription URL to auto-convert and sync into Proxy & AI."}
      </p>

      <form className={styles.subForm} onSubmit={(e) => void handleAdd(e)}>
        <Field label={isZh ? "机场名称" : "Name"}>
          <input
            type="text"
            className="input"
            value={name}
            disabled={busy}
            placeholder={isZh ? "例如：MyAirport（字母/数字/中文/_/-）" : "e.g. MyAirport"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label={isZh ? "订阅链接" : "Subscription URL"}>
          <input
            type="url"
            className="input"
            value={url}
            disabled={busy}
            placeholder="https://..."
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        <div className={styles.subModeRow}>
          <span className={styles.subModeLabel}>{isZh ? "节点模式" : "Group Mode"}</span>
          <div className={styles.subModePills}>
            <button
              type="button"
              className={cx(styles.subModeBtn, subType === "urltest" && styles.subModeBtnActive)}
              disabled={busy}
              onClick={() => setSubType("urltest")}
            >
              {isZh ? "自动测速 (URLTest)" : "Auto (URLTest)"}
            </button>
            <button
              type="button"
              className={cx(styles.subModeBtn, subType === "selector" && styles.subModeBtnActive)}
              disabled={busy}
              onClick={() => setSubType("selector")}
            >
              {isZh ? "手动选节点 (Selector)" : "Manual (Selector)"}
            </button>
          </div>
        </div>
        <Toggle
          label={isZh ? "自动过滤无效提示节点与纯 IPv6" : "Filter info/junk nodes & IPv6-only"}
          value={filterJunk}
          disabled={busy}
          onChange={setFilterJunk}
        />
        {errorMsg && <div className={styles.subError}>{errorMsg}</div>}
        <div className={styles.subFormActions}>
          <Button type="button" disabled={busy} onClick={props.onClose}>
            {isZh ? "取消" : "Cancel"}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {submitting ? <Spinner /> : <Icon name="add" size={16} />}
            {submitting
              ? isZh
                ? "拉取并转换中..."
                : "Converting..."
              : isZh
                ? "添加并自动转换"
                : "Add & Convert"}
          </Button>
        </div>
      </form>

      {providers.length > 0 && (
        <div className={styles.subListSection}>
          <div className={styles.subListTitle}>
            {isZh ? `当前订阅 (${providers.length})` : `Current Subscriptions (${providers.length})`}
          </div>
          <div className={styles.subList}>
            {providers.map((p) => {
              const isDeleting = deletingName === p.name;
              const isConfirming = confirmDelete === p.name;
              return (
                <div key={p.name} className={styles.subListItem}>
                  <div className={styles.subListInfo}>
                    <span className={styles.subListName}>{p.name}</span>
                    <Badge tone="neutral">
                      {p.type === "selector" ? "Selector" : "URLTest"}
                    </Badge>
                    <span className={styles.subListCount}>
                      {isZh ? `${p.nodes} 节点` : `${p.nodes} nodes`}
                    </span>
                  </div>
                  <Button
                    size="small"
                    variant={isConfirming ? "danger" : undefined}
                    disabled={busy || providers.length <= 1}
                    title={
                      providers.length <= 1
                        ? isZh
                          ? "至少保留一个订阅"
                          : "Keep at least one subscription"
                        : undefined
                    }
                    onClick={() => void handleDelete(p.name)}
                  >
                    {isDeleting ? <Spinner /> : <Icon name="delete" size={14} />}
                    {isConfirming ? (isZh ? "确认删除?" : "Confirm?") : isZh ? "删除" : "Delete"}
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Dialog>
  );
}
