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
  isZh: boolean;
}) {
  const { groupsByTag, detours, isZh } = props;
  const normalized = props.currentMode.toLowerCase();
  const proxyGroup = groupsByTag.get("Proxy");
  const aiGroup = groupsByTag.get("AI");

  const airportOptions = proxyGroup?.items ?? [];
  const chainedOptions = (aiGroup?.items ?? []).filter((item) => Boolean(detours[item.tag]?.detour));
  const selectedAirport = proxyGroup?.selected || airportOptions[0]?.tag || "";
  const airportLeaf = selectedAirport ? resolveLeaf(selectedAirport, groupsByTag).leaf : "";
  const isChainEnabled = aiGroup !== undefined && Boolean(detours[aiGroup.selected]?.detour);
  const selectedLanding = isChainEnabled ? aiGroup.selected : "";
  const landingServer = selectedLanding ? detours[selectedLanding]?.server : undefined;
  const directAirportTag = !isChainEnabled && aiGroup ? aiGroup.selected : selectedAirport;
  const directAirportLeaf = directAirportTag ? resolveLeaf(directAirportTag, groupsByTag).leaf : "";

  const canToggleChain = normalized !== "direct" && chainedOptions.length > 0 && airportOptions.length > 0;

  return (
    <div className={styles.modeCard}>
      <Card
        icon="route"
        title={isZh ? "出口路径与链式代理" : "Egress & Chain Proxy"}
      >
        <div className={styles.controlBar}>
          {props.modeList.length > 1 && (
            <AdaptiveSegmented
              options={props.modeList.map((mode) => ({
                value: mode,
                label: formatModeLabel(mode, isZh),
              }))}
              value={props.currentMode}
              onChange={props.onModeChange}
            />
          )}
          {canToggleChain && (
            <AdaptiveSegmented
              options={[
                { value: "chain", label: isZh ? "链式代理 (A→B)" : "Chain (A→B)" },
                { value: "single", label: isZh ? "单跳机场" : "Single-Hop" },
              ]}
              value={isChainEnabled ? "chain" : "single"}
              onChange={(val) => props.onToggleChain(val === "chain")}
            />
          )}
          {props.inboundSettings && (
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
          )}
          {props.inboundSaving && (
            <span className={styles.dnsSaving}>
              <Spinner />
              <span>{isZh ? "切换模式中..." : "Switching..."}</span>
            </span>
          )}
        </div>

        <div className={styles.routeSummary}>
          {normalized === "direct" ? (
            <div className={styles.flowTrack}>
              <div className={cx(styles.flowBox, styles.flowBoxLocal)}>
                <div className={styles.flowBoxKind}>{isZh ? "起点" : "Source"}</div>
                <div className={styles.flowBoxMain}>{isZh ? "本机" : "Local"}</div>
              </div>
              <span className={styles.flowArrow}>→</span>
              <div className={cx(styles.flowBox, styles.flowBoxDirect)}>
                <div className={styles.flowBoxKind}>{isZh ? "模式" : "Mode"}</div>
                <div className={styles.flowBoxMain}>{isZh ? "直连 Direct" : "Direct"}</div>
                <div className={styles.flowBoxSub}>{isZh ? "不经过任何代理" : "Bypass all proxies"}</div>
              </div>
              <span className={styles.flowArrow}>→</span>
              <EgressIpBox
                label={isZh ? "当前公网 IP" : "Public IP"}
                loading={props.egressLoading}
                info={props.egressInfo}
                isZh={isZh}
                onRefresh={props.onRefreshEgress}
              />
            </div>
          ) : normalized === "global" ? (
            <div className={styles.flowTrack}>
              <div className={cx(styles.flowBox, styles.flowBoxLocal)}>
                <div className={styles.flowBoxKind}>{isZh ? "全局流量" : "Global"}</div>
                <div className={styles.flowBoxMain}>{isZh ? "本机" : "Local"}</div>
              </div>
              <span className={styles.flowArrow}>→</span>
              {isChainEnabled ? (
                <>
                  <div className={cx(styles.flowBox, styles.flowBoxTransit)}>
                    <div className={styles.flowBoxKind}>{isZh ? "A · 前置中转" : "A · Relay"}</div>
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
                      <div className={styles.flowBoxSub} title={airportLeaf}>
                        {airportLeaf}
                      </div>
                    )}
                  </div>
                  <span className={styles.flowArrow}>→</span>
                  <div className={cx(styles.flowBox, styles.flowBoxLanding)}>
                    <div className={styles.flowBoxKind}>{isZh ? "B · 落地节点" : "B · Landing"}</div>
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
                  <div className={styles.flowBoxKind}>{isZh ? "机场出口 (单跳)" : "Airport Exit"}</div>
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
                    <div className={styles.flowBoxSub} title={directAirportLeaf}>
                      {directAirportLeaf}
                    </div>
                  )}
                </div>
              )}
              <span className={styles.flowArrow}>→</span>
              <EgressIpBox
                label={isZh ? "实测出口 IP" : "Live Exit IP"}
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
                    <div className={styles.flowBoxKind}>{isZh ? "海外默认" : "Overseas"}</div>
                    <div className={styles.flowBoxMain}>{isZh ? "本机" : "Local"}</div>
                  </div>
                  <span className={styles.flowArrow}>→</span>
                  <div className={cx(styles.flowBox, styles.flowBoxLanding)}>
                    <div className={styles.flowBoxKind}>{isZh ? "A · 机场出口" : "A · Airport"}</div>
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
                      <div className={styles.flowBoxSub} title={airportLeaf}>
                        {airportLeaf}
                      </div>
                    )}
                  </div>
                  <span className={styles.flowArrow}>→</span>
                  <EgressIpBox
                    label={isZh ? "海外实测 IP" : "Live Exit IP"}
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
                    <div className={styles.flowBoxKind}>{isZh ? "AI 域名" : "AI Domains"}</div>
                    <div className={styles.flowBoxMain}>{isZh ? "本机" : "Local"}</div>
                  </div>
                  <span className={styles.flowArrow}>→</span>
                  {isChainEnabled ? (
                    <>
                      <div className={cx(styles.flowBox, styles.flowBoxTransit)}>
                        <div className={styles.flowBoxKind}>{isZh ? "A · 前置中转" : "A · Relay"}</div>
                        <div className={styles.flowBoxMain}>{selectedAirport}</div>
                        {airportLeaf && airportLeaf !== selectedAirport && (
                          <div className={styles.flowBoxSub} title={airportLeaf}>
                            {airportLeaf}
                          </div>
                        )}
                      </div>
                      <span className={styles.flowArrow}>→</span>
                      <div className={cx(styles.flowBox, styles.flowBoxLanding)}>
                        <div className={styles.flowBoxKind}>{isZh ? "B · AI 落地" : "B · AI Exit"}</div>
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
                      <span className={styles.flowArrow}>→</span>
                      <div className={cx(styles.flowBox, styles.flowBoxExit)}>
                        <div className={styles.flowBoxKind}>{isZh ? "AI 出口 IP" : "AI Exit IP"}</div>
                        <div className={styles.flowBoxMain}>
                          <span className={styles.ipValue}>{landingServer || selectedLanding}</span>
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className={cx(styles.flowBox, styles.flowBoxLanding)}>
                        <div className={styles.flowBoxKind}>{isZh ? "机场直出" : "Airport"}</div>
                        <div className={styles.flowBoxMain}>{directAirportTag}</div>
                        {directAirportLeaf && directAirportLeaf !== directAirportTag && (
                          <div className={styles.flowBoxSub} title={directAirportLeaf}>
                            {directAirportLeaf}
                          </div>
                        )}
                      </div>
                      <span className={styles.flowArrow}>→</span>
                      <div className={cx(styles.flowBox, styles.flowBoxDirect)}>
                        <div className={styles.flowBoxKind}>{isZh ? "出口" : "Exit"}</div>
                        <div className={styles.flowBoxMain}>{isZh ? "同海外出口 IP" : "Same as Overseas"}</div>
                      </div>
                    </>
                  )}
                </div>
              )}
              <div className={styles.cnHint}>
                {isZh ? "国内流量：本机 → 直连 (Direct)" : "CN Traffic: Local → Direct"}
              </div>
            </div>
          )}
        </div>

        {props.dnsSettings && (
          <div className={styles.dnsStrip}>
            {props.inboundSettings && props.inboundSettings.mode !== "tun" ? (
              <>
                <div className={styles.dnsControls}>
                  <span className={styles.dnsLabel}>
                    <Icon name="dns" size={14} />
                    <span>DNS</span>
                  </span>
                  <Badge tone={props.inboundSettings.mode === "system" ? "info" : "neutral"}>
                    {props.inboundSettings.mode === "system"
                      ? isZh
                        ? `系统代理 · :${props.inboundSettings.mixedPort || 7890}`
                        : `System Proxy · :${props.inboundSettings.mixedPort || 7890}`
                      : isZh
                        ? `仅端口 · :${props.inboundSettings.mixedPort || 7890} / :${props.inboundSettings.socksPort || 7891}`
                        : `Port Only · :${props.inboundSettings.mixedPort || 7890} / :${props.inboundSettings.socksPort || 7891}`}
                  </Badge>
                  <Button size="small" disabled={props.dnsFlushing} onClick={props.onFlushDns}>
                    {props.dnsFlushing ? <Spinner /> : <Icon name={props.dnsFlushed ? "check" : "sync"} size={14} />}
                    {props.dnsFlushed ? (isZh ? "已清缓存" : "Flushed") : isZh ? "清缓存" : "Flush DNS"}
                  </Button>
                </div>
                <div className={styles.dnsCaption}>
                  {props.inboundSettings.mode === "system"
                    ? isZh
                      ? `系统代理模式：浏览器等代理流量经 127.0.0.1:${props.inboundSettings.mixedPort || 7890} 由远端落地解析（零泄露），系统 DNS 已恢复默认网卡（无需 FakeIP）`
                      : `System proxy: proxied apps resolve remotely via 127.0.0.1:${props.inboundSettings.mixedPort || 7890}; system DNS restored to default interface`
                    : isZh
                      ? `仅本地端口：未开启 TUN 也未修改系统代理/DNS，仅向手动指向 127.0.0.1:${props.inboundSettings.mixedPort || 7890} (Mixed) / :${props.inboundSettings.socksPort || 7891} (SOCKS5) 的应用提供代理`
                      : `Port-only: TUN & system proxy off; point apps manually to 127.0.0.1:${props.inboundSettings.mixedPort || 7890} (Mixed) or :${props.inboundSettings.socksPort || 7891} (SOCKS5)`}
                </div>
              </>
            ) : (
              <>
                <div className={styles.dnsControls}>
                  <span className={styles.dnsLabel}>
                    <Icon name="dns" size={14} />
                    <span>DNS</span>
                  </span>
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
                        : "Zero-Leak · Remote Exit DNS"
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
            <div className={styles.dnsCaption}>
              {normalized === "direct"
                ? isZh
                  ? `直连解析：${props.dnsSettings.directDns}（已自动绕过 FakeIP 与代理 DNS）`
                  : `Direct DNS: ${props.dnsSettings.directDns} (FakeIP & proxy DNS bypassed)`
                : normalized === "global"
                  ? props.dnsSettings.fakeipEnabled
                    ? isZh
                      ? `全局 DNS 已隐身：本机仅回 FakeIP (${props.dnsSettings.fakeipRange}) 并拦截 HTTPS/AAAA 泄露，域名由落地节点远端解析（${props.dnsSettings.directDns} 仅后台静默解析机场节点）`
                      : `Global stealth: local FakeIP (${props.dnsSettings.fakeipRange}) + HTTPS/AAAA blocked, domains resolved on remote exit (${props.dnsSettings.directDns} only bootstraps airport hosts)`
                    : isZh
                      ? `全局真实 IP：DoH ${props.dnsSettings.remoteDns} 经 ${isChainEnabled ? selectedLanding : directAirportTag} 出口解析（与落地同区域）`
                      : `Global Real-IP: DoH ${props.dnsSettings.remoteDns} via ${isChainEnabled ? selectedLanding : directAirportTag} exit`
                  : props.dnsSettings.fakeipEnabled
                    ? isZh
                      ? `国内直连 ${props.dnsSettings.directDns} · 海外/AI 已隐身（FakeIP + 拦截 HTTPS/AAAA，由出口节点远端解析）`
                      : `CN Direct ${props.dnsSettings.directDns} · Overseas/AI Stealth (FakeIP + HTTPS/AAAA blocked, resolved on exit)`
                    : isZh
                      ? `国内直连 ${props.dnsSettings.directDns} · 海外 DoH ${props.dnsSettings.remoteDns}（AI 域名经落地解析）`
                      : `CN Direct ${props.dnsSettings.directDns} · Overseas DoH ${props.dnsSettings.remoteDns} (AI via landing)`}
                </div>
              </>
            )}
            {normalized !== "direct" && (
              <div className={styles.leakRow}>
                <div className={styles.leakStatus}>
                  {props.leakLoading ? (
                    <Badge tone="info">
                      <Spinner />
                      <span>{isZh ? "自动检测 DNS 泄露中..." : "Checking DNS leak..."}</span>
                    </Badge>
                  ) : props.leakResult ? (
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
                  ) : (
                    <Badge tone="neutral">{isZh ? "未检测到泄露结果" : "Leak check unavailable"}</Badge>
                  )}
                  {!props.leakLoading && props.leakResult && (
                    <span
                      className={cx(
                        styles.leakDetail,
                        props.leakResult.status === "leak" && styles.leakDetailDanger,
                      )}
                    >
                      {isZh ? props.leakResult.summaryZh : props.leakResult.summaryEn}
                      {props.leakResult.dnsServers.length > 0 && (
                        <>
                          {" · "}
                          {Array.from(
                            new Set(
                              props.leakResult.dnsServers.map((d) => {
                                const flag = countryCodeToFlag(d.countryCode);
                                return [flag, d.org || d.country || d.countryCode || d.ip].filter(Boolean).join(" ");
                              }),
                            ),
                          ).join(", ")}
                        </>
                      )}
                    </span>
                  )}
                </div>
                <Button size="small" disabled={props.leakLoading} onClick={props.onCheckLeak}>
                  {props.leakLoading ? <Spinner /> : <Icon name="sync" size={14} />}
                  {isZh ? "重测泄露" : "Re-check"}
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>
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

  return (
    <div className="page">
      <PageHeader
        title={t("Groups")}
        actions={
          providers.length > 0 ? (
            <div className={styles.headerActions}>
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
