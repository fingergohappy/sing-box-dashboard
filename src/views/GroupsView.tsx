import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";

import type { Server } from "../api/config";
import { proxyDisplayType, urlTestDelayTone } from "../api/format";
import { useStream } from "../api/stream";
import {
  countryCodeToFlag,
  fetchDnsSettings,
  fetchEgressIp,
  fetchSubscriptionStatus,
  flushDnsCache,
  formatSubClock,
  formatTrafficSummary,
  refreshSubscription,
  updateDnsSettings,
  type DnsSettings,
  type EgressInfo,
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
  Dialog,
  IconButton,
  MenuItem,
  Spinner,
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

function DnsSettingsDialog(props: {
  settings: DnsSettings;
  isZh: boolean;
  saving: boolean;
  onSave: (payload: {
    fakeipEnabled: boolean;
    directDns: string;
    remoteDns: string;
    strategy: string;
  }) => void;
  onClose: () => void;
}) {
  const { isZh } = props;
  const [fakeipEnabled, setFakeipEnabled] = useState(props.settings.fakeipEnabled);
  const [directDns, setDirectDns] = useState(props.settings.directDns || "223.5.5.5");
  const [remoteDns, setRemoteDns] = useState(props.settings.remoteDns || "1.1.1.1");
  const [strategy, setStrategy] = useState(props.settings.strategy || "ipv4_only");

  return (
    <Dialog onClose={props.onClose}>
      <h3>{isZh ? "DNS 与 FakeIP 设置" : "DNS & FakeIP Settings"}</h3>
      <div className={styles.dnsForm}>
        <div className={styles.dnsField}>
          <span className="field-label">{isZh ? "FakeIP 模式" : "FakeIP Mode"}</span>
          <AdaptiveSegmented
            options={[
              { value: "on", label: isZh ? "开启 FakeIP (秒连)" : "FakeIP On" },
              { value: "off", label: isZh ? "关闭 (纯 Real-IP)" : "Off (Real-IP)" },
            ]}
            value={fakeipEnabled ? "on" : "off"}
            onChange={(v) => setFakeipEnabled(v === "on")}
          />
          <span className={styles.dnsHelp}>
            {isZh
              ? `已开启独立 DNS 缓存 + FakeIP TTL=${props.settings.fakeipTtl}s，切换直连自动清系统 DNS 缓存`
              : `Independent DNS cache + FakeIP TTL=${props.settings.fakeipTtl}s enabled; auto-flushes system DNS on mode switch.`}
          </span>
        </div>

        <div className={styles.dnsField}>
          <label className="field-label" htmlFor="dns-direct-input">
            {isZh ? "国内 / 直连 DNS" : "Direct / CN DNS"}
          </label>
          <input
            id="dns-direct-input"
            className="input"
            type="text"
            value={directDns}
            onChange={(e) => setDirectDns(e.target.value)}
            placeholder="223.5.5.5"
          />
          <div className={styles.dnsPresets}>
            {["223.5.5.5", "119.29.29.29", "223.6.6.6"].map((preset) => (
              <button
                key={preset}
                type="button"
                className={styles.presetChip}
                onClick={() => setDirectDns(preset)}
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.dnsField}>
          <label className="field-label" htmlFor="dns-remote-input">
            {isZh ? "海外远程 DNS (DoH)" : "Remote DNS (DoH)"}
          </label>
          <input
            id="dns-remote-input"
            className="input"
            type="text"
            value={remoteDns}
            onChange={(e) => setRemoteDns(e.target.value)}
            placeholder="1.1.1.1"
          />
          <div className={styles.dnsPresets}>
            {["1.1.1.1", "8.8.8.8"].map((preset) => (
              <button
                key={preset}
                type="button"
                className={styles.presetChip}
                onClick={() => setRemoteDns(preset)}
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.dnsField}>
          <span className="field-label">{isZh ? "域名解析策略" : "IP Strategy"}</span>
          <AdaptiveSegmented
            options={[
              { value: "ipv4_only", label: isZh ? "仅 IPv4" : "IPv4 Only" },
              { value: "prefer_ipv4", label: isZh ? "优先 IPv4" : "Prefer IPv4" },
            ]}
            value={strategy}
            onChange={setStrategy}
          />
        </div>

        <div className={styles.dnsActions}>
          <Button onClick={props.onClose} disabled={props.saving}>
            {isZh ? "取消" : "Cancel"}
          </Button>
          <Button
            variant="primary"
            disabled={props.saving || !directDns.trim() || !remoteDns.trim()}
            onClick={() =>
              props.onSave({
                fakeipEnabled,
                directDns: directDns.trim(),
                remoteDns: remoteDns.trim(),
                strategy,
              })
            }
          >
            {props.saving ? <Spinner /> : null}
            {isZh ? "保存并应用" : "Save & Apply"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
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
  dnsFlushing: boolean;
  dnsFlushed: boolean;
  onFlushDns: () => void;
  onOpenDnsConfig: () => void;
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
            <span className={styles.dnsStripText}>
              <Icon name="dns" size={14} />
              <span>
                {normalized === "direct"
                  ? isZh
                    ? `DNS：直连 ${props.dnsSettings.directDns}（已绕过 FakeIP）`
                    : `DNS: Direct ${props.dnsSettings.directDns} (FakeIP bypassed)`
                  : normalized === "rule"
                    ? isZh
                      ? `DNS：国内 ${props.dnsSettings.directDns} · 海外 ${
                          props.dnsSettings.fakeipEnabled
                            ? `FakeIP (${props.dnsSettings.fakeipRange})`
                            : `DoH ${props.dnsSettings.remoteDns}`
                        }`
                      : `DNS: CN ${props.dnsSettings.directDns} · Proxy ${
                          props.dnsSettings.fakeipEnabled
                            ? `FakeIP (${props.dnsSettings.fakeipRange})`
                            : `DoH ${props.dnsSettings.remoteDns}`
                        }`
                    : isZh
                      ? `DNS：${
                          props.dnsSettings.fakeipEnabled
                            ? `FakeIP (${props.dnsSettings.fakeipRange})`
                            : `DoH ${props.dnsSettings.remoteDns}`
                        }`
                      : `DNS: ${
                          props.dnsSettings.fakeipEnabled
                            ? `FakeIP (${props.dnsSettings.fakeipRange})`
                            : `DoH ${props.dnsSettings.remoteDns}`
                        }`}
              </span>
            </span>
            <span className={styles.dnsStripActions}>
              <Button size="small" disabled={props.dnsFlushing} onClick={props.onFlushDns}>
                {props.dnsFlushing ? <Spinner /> : <Icon name={props.dnsFlushed ? "check" : "sync"} size={14} />}
                {props.dnsFlushed
                  ? isZh
                    ? "已清缓存"
                    : "Flushed"
                  : isZh
                    ? "清 DNS 缓存"
                    : "Flush DNS"}
              </Button>
              <Button size="small" onClick={props.onOpenDnsConfig}>
                <Icon name="tune" size={14} />
                {isZh ? "DNS 设置" : "DNS Config"}
              </Button>
            </span>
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
  const [dnsDialogOpen, setDnsDialogOpen] = useState(false);
  const [dnsSaving, setDnsSaving] = useState(false);
  const [dnsFlushing, setDnsFlushing] = useState(false);
  const [dnsFlushed, setDnsFlushed] = useState(false);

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

  const handleSaveDns = async (payload: {
    fakeipEnabled: boolean;
    directDns: string;
    remoteDns: string;
    strategy: string;
  }) => {
    setDnsSaving(true);
    try {
      const updated = await updateDnsSettings(props.server, payload);
      setDnsSettings(updated);
      setDnsDialogOpen(false);
      api.reconnectNow();
      setEgressNonce((n) => n + 1);
    } catch (error) {
      showError(error);
    } finally {
      setDnsSaving(false);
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
          dnsFlushing={dnsFlushing}
          dnsFlushed={dnsFlushed}
          onFlushDns={() => void handleFlushDns()}
          onOpenDnsConfig={() => setDnsDialogOpen(true)}
          isZh={isZh}
        />
      )}
      {dnsDialogOpen && dnsSettings && (
        <DnsSettingsDialog
          settings={dnsSettings}
          isZh={isZh}
          saving={dnsSaving}
          onSave={(payload) => void handleSaveDns(payload)}
          onClose={() => setDnsDialogOpen(false)}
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
