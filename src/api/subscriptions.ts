import { serverConnectUrl, type Server } from "./config";

export interface SubscriptionUserInfo {
  upload?: number;
  download?: number;
  total?: number;
  expire?: number;
}

export interface SubscriptionProvider {
  name: string;
  type?: string;
  nodes: number;
  updatedAt?: string;
  userinfo?: SubscriptionUserInfo | null;
  lastError?: string;
}

export interface AddSubscriptionPayload {
  name: string;
  url: string;
  type: "urltest" | "selector";
  filterJunk?: boolean;
  filterIpv6Only?: boolean;
}

export interface OutboundDetourInfo {
  detour: string;
  server?: string;
}

export interface EgressInfo {
  ok: boolean;
  ip?: string;
  country?: string;
  countryCode?: string;
  city?: string;
  isp?: string;
  latencyMs?: number;
  error?: string;
}

export interface DnsSettings {
  ok: boolean;
  fakeipEnabled: boolean;
  leakShield?: boolean;
  aiDnsEnabled?: boolean;
  fakeipRange: string;
  fakeipTtl: number;
  directDns: string;
  remoteDns: string;
  strategy: string;
  independentCache: boolean;
  error?: string;
}

export interface DnsUpdatePayload {
  fakeipEnabled?: boolean;
  directDns?: string;
  remoteDns?: string;
  strategy?: string;
}

export type InboundMode = "tun" | "system" | "port";

export interface InboundSettings {
  ok: boolean;
  mode: InboundMode;
  tunEnabled: boolean;
  systemProxy: boolean;
  mixedPort?: number;
  socksPort?: number;
  httpPort?: number;
  error?: string;
}

export interface DnsLeakResolver {
  ip: string;
  countryCode?: string;
  country?: string;
  org?: string;
}

export interface DnsLeakResult {
  ok: boolean;
  status: "safe" | "warn" | "leak" | "direct";
  summaryZh: string;
  summaryEn: string;
  exitIp?: string;
  exitCountry?: string;
  exitOrg?: string;
  dnsServers: DnsLeakResolver[];
  inboundMode?: string;
  fakeipActive?: boolean;
  type65Blocked?: boolean;
  checkedAt?: string;
  durationMs?: number;
  error?: string;
}

export interface StaticNodeInfo {
  tag: string;
  type: string;
  server?: string;
  serverPort?: number;
  detour?: string;
}

export interface CustomGroupInfo {
  name: string;
  type: "selector" | "urltest" | string;
  nodes: number;
  members: StaticNodeInfo[];
}

export interface ChainOptions {
  airports: string[];
  customGroups?: CustomGroupInfo[];
  staticNodes: StaticNodeInfo[];
}

export interface CreateCustomGroupPayload {
  name: string;
  type: "selector" | "urltest";
  uris?: string;
  manualNode?: AddStaticNodePayload;
  existingTags?: string[];
}

export interface AddGroupNodesPayload {
  group: string;
  uris?: string;
  manualNode?: AddStaticNodePayload;
  existingTags?: string[];
}

export interface ChainResponse {
  ok: boolean;
  hops: string[];
  reloaded?: boolean;
  options: ChainOptions;
  detours?: Record<string, OutboundDetourInfo>;
  error?: string;
}

export interface AddStaticNodePayload {
  uri?: string;
  name?: string;
  type?: "socks5" | "ss";
  server?: string;
  port?: number;
  method?: string;
  username?: string;
  password?: string;
}

export interface SubscriptionStatusResponse {
  ok: boolean;
  running: boolean;
  runningProvider?: string;
  totalNodes: number;
  providers: SubscriptionProvider[];
  detours?: Record<string, OutboundDetourInfo>;
  lastError?: string;
  interval?: string;
}

export interface SubscriptionRefreshResponse {
  ok: boolean;
  provider?: string;
  updatedAt?: string;
  totalNodes: number;
  providers?: SubscriptionProvider[];
  detours?: Record<string, OutboundDetourInfo>;
  durationMs?: number;
  error?: string;
}

function buildRefreshEndpoint(serverUrl: string, pathAndQuery: string): string | null {
  try {
    const connectUrl = serverConnectUrl(serverUrl);
    if (!connectUrl) {
      return null;
    }
    const url = new URL(connectUrl);
    url.port = "9095";
    const [pathname, search = ""] = pathAndQuery.split("?");
    url.pathname = pathname;
    url.search = search ? `?${search}` : "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function authHeaders(server: Server): Record<string, string> {
  return server.secret ? { Authorization: `Bearer ${server.secret}` } : {};
}

export async function fetchSubscriptionStatus(
  server: Server,
  signal?: AbortSignal,
): Promise<SubscriptionStatusResponse | null> {
  const endpoint = buildRefreshEndpoint(server.url, "/status");
  if (!endpoint) {
    return null;
  }
  try {
    const res = await fetch(endpoint, {
      method: "GET",
      headers: authHeaders(server),
      signal,
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as SubscriptionStatusResponse;
    if (!data || data.ok !== true || !Array.isArray(data.providers)) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

export async function refreshSubscription(
  server: Server,
  provider?: string,
): Promise<SubscriptionRefreshResponse> {
  const path = provider ? `/refresh?provider=${encodeURIComponent(provider)}` : "/refresh";
  const endpoint = buildRefreshEndpoint(server.url, path);
  if (!endpoint) {
    throw new Error("Invalid server URL");
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers: authHeaders(server),
  });
  let data: SubscriptionRefreshResponse | null = null;
  try {
    data = (await res.json()) as SubscriptionRefreshResponse;
  } catch {
    // Fall back to HTTP status.
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function reloadConfig(server: Server): Promise<SubscriptionRefreshResponse> {
  const endpoint = buildRefreshEndpoint(server.url, "/reload");
  if (!endpoint) {
    throw new Error("Invalid server URL");
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers: authHeaders(server),
  });
  let data: SubscriptionRefreshResponse | null = null;
  try {
    data = (await res.json()) as SubscriptionRefreshResponse;
  } catch {
    // Fall back to HTTP status.
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function addSubscription(
  server: Server,
  payload: AddSubscriptionPayload,
): Promise<SubscriptionRefreshResponse> {
  const endpoint = buildRefreshEndpoint(server.url, "/subscriptions");
  if (!endpoint) {
    throw new Error("Invalid server URL");
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      ...authHeaders(server),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let data: SubscriptionRefreshResponse | null = null;
  try {
    data = (await res.json()) as SubscriptionRefreshResponse;
  } catch {
    // Fall back to HTTP status.
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function deleteSubscription(
  server: Server,
  name: string,
): Promise<SubscriptionRefreshResponse> {
  const endpoint = buildRefreshEndpoint(server.url, `/subscriptions?name=${encodeURIComponent(name)}`);
  if (!endpoint) {
    throw new Error("Invalid server URL");
  }
  const res = await fetch(endpoint, {
    method: "DELETE",
    headers: authHeaders(server),
  });
  let data: SubscriptionRefreshResponse | null = null;
  try {
    data = (await res.json()) as SubscriptionRefreshResponse;
  } catch {
    // Fall back to HTTP status.
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchEgressIp(
  server: Server,
  signal?: AbortSignal,
): Promise<EgressInfo | null> {
  const endpoint = buildRefreshEndpoint(server.url, "/egress");
  if (!endpoint) {
    return null;
  }
  try {
    const res = await fetch(endpoint, {
      method: "GET",
      headers: authHeaders(server),
      signal,
    });
    const data = (await res.json()) as EgressInfo;
    if (!res.ok || !data || data.ok !== true || !data.ip) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

export async function fetchDnsSettings(
  server: Server,
  signal?: AbortSignal,
): Promise<DnsSettings | null> {
  const endpoint = buildRefreshEndpoint(server.url, "/dns");
  if (!endpoint) {
    return null;
  }
  try {
    const res = await fetch(endpoint, {
      method: "GET",
      headers: authHeaders(server),
      signal,
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as DnsSettings;
    return data?.ok === true ? data : null;
  } catch {
    return null;
  }
}

export async function updateDnsSettings(
  server: Server,
  payload: DnsUpdatePayload,
): Promise<DnsSettings> {
  const endpoint = buildRefreshEndpoint(server.url, "/dns");
  if (!endpoint) {
    throw new Error("Invalid server URL");
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      ...authHeaders(server),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let data: DnsSettings | null = null;
  try {
    data = (await res.json()) as DnsSettings;
  } catch {
    // Fall back to HTTP status.
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function flushDnsCache(server: Server): Promise<boolean> {
  const endpoint = buildRefreshEndpoint(server.url, "/dns/flush");
  if (!endpoint) {
    return false;
  }
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: authHeaders(server),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchDnsLeak(
  server: Server,
  signal?: AbortSignal,
): Promise<DnsLeakResult | null> {
  const endpoint = buildRefreshEndpoint(server.url, "/dns/leak");
  if (!endpoint) {
    return null;
  }
  try {
    const res = await fetch(endpoint, {
      method: "GET",
      headers: authHeaders(server),
      signal,
    });
    const data = (await res.json()) as DnsLeakResult;
    if (!res.ok || !data || data.ok !== true) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

export async function fetchChainState(
  server: Server,
  signal?: AbortSignal,
): Promise<ChainResponse | null> {
  const endpoint = buildRefreshEndpoint(server.url, "/chain");
  if (!endpoint) {
    return null;
  }
  try {
    const res = await fetch(endpoint, {
      method: "GET",
      headers: authHeaders(server),
      signal,
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as ChainResponse;
    return data?.ok === true ? data : null;
  } catch {
    return null;
  }
}

export async function updateChainHops(
  server: Server,
  hops: string[],
): Promise<ChainResponse> {
  const endpoint = buildRefreshEndpoint(server.url, "/chain");
  if (!endpoint) {
    throw new Error("Invalid server URL");
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      ...authHeaders(server),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ hops }),
  });
  let data: ChainResponse | null = null;
  try {
    data = (await res.json()) as ChainResponse;
  } catch {
    // Fall back to HTTP status.
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function addStaticNode(
  server: Server,
  payload: AddStaticNodePayload,
): Promise<ChainResponse> {
  const endpoint = buildRefreshEndpoint(server.url, "/static-nodes");
  if (!endpoint) {
    throw new Error("Invalid server URL");
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      ...authHeaders(server),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let data: ChainResponse | null = null;
  try {
    data = (await res.json()) as ChainResponse;
  } catch {
    // Fall back to HTTP status.
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function deleteStaticNode(
  server: Server,
  tag: string,
): Promise<ChainResponse> {
  const endpoint = buildRefreshEndpoint(server.url, `/static-nodes?tag=${encodeURIComponent(tag)}`);
  if (!endpoint) {
    throw new Error("Invalid server URL");
  }
  const res = await fetch(endpoint, {
    method: "DELETE",
    headers: authHeaders(server),
  });
  let data: ChainResponse | null = null;
  try {
    data = (await res.json()) as ChainResponse;
  } catch {
    // Fall back to HTTP status.
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchInboundSettings(
  server: Server,
  signal?: AbortSignal,
): Promise<InboundSettings | null> {
  const endpoint = buildRefreshEndpoint(server.url, "/inbound");
  if (!endpoint) {
    return null;
  }
  try {
    const res = await fetch(endpoint, {
      method: "GET",
      headers: authHeaders(server),
      signal,
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as InboundSettings;
    return data?.ok === true ? data : null;
  } catch {
    return null;
  }
}

export async function updateInboundMode(
  server: Server,
  mode: InboundMode,
): Promise<InboundSettings> {
  const endpoint = buildRefreshEndpoint(server.url, "/inbound");
  if (!endpoint) {
    throw new Error("Invalid server URL");
  }
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      ...authHeaders(server),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ mode }),
  });
  let data: InboundSettings | null = null;
  try {
    data = (await res.json()) as InboundSettings;
  } catch {
    // Fall back to HTTP status.
  }
  if (!res.ok || !data || data.ok !== true) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

export function countryCodeToFlag(code?: string): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) {
    return "";
  }
  const upper = code.toUpperCase();
  return String.fromCodePoint(
    0x1f1e6 + upper.charCodeAt(0) - 65,
    0x1f1e6 + upper.charCodeAt(1) - 65,
  );
}

export function formatSubClock(iso?: string): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (sameDay) {
    return `${hh}:${mm}`;
  }
  const mo = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${mo}-${dd} ${hh}:${mm}`;
}

function formatGiB(bytes: number): string {
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 100) {
    return `${Math.round(gib)}G`;
  }
  if (gib >= 1) {
    return `${gib.toFixed(1)}G`;
  }
  const mib = bytes / (1024 * 1024);
  return `${Math.round(mib)}M`;
}

export function formatTrafficSummary(
  info?: SubscriptionUserInfo | null,
  isZh = false,
): string | null {
  if (!info) {
    return null;
  }
  const parts: string[] = [];
  const used = (info.upload ?? 0) + (info.download ?? 0);
  if (typeof info.total === "number" && info.total > 0) {
    parts.push(`${formatGiB(used)}/${formatGiB(info.total)}`);
  }
  if (typeof info.expire === "number" && info.expire > 0) {
    const d = new Date(info.expire * 1000);
    if (!Number.isNaN(d.getTime())) {
      const yyyy = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      parts.push(isZh ? `到期 ${yyyy}-${mo}-${dd}` : `exp ${yyyy}-${mo}-${dd}`);
    }
  }
  return parts.length ? parts.join(" · ") : null;
}

export function getTrafficUsage(
  info?: SubscriptionUserInfo | null,
): { percent: number; tone: "good" | "medium" | "bad" } | null {
  if (!info || typeof info.total !== "number" || info.total <= 0) {
    return null;
  }
  const used = (info.upload ?? 0) + (info.download ?? 0);
  const percent = Math.min(100, Math.max(0, Math.round((used / info.total) * 100)));
  const tone = percent >= 90 ? "bad" : percent >= 70 ? "medium" : "good";
  return { percent, tone };
}

export async function createCustomGroup(
  server: Server,
  payload: CreateCustomGroupPayload,
): Promise<ChainResponse> {
  const endpoint = buildRefreshEndpoint(server.url, "/custom-groups");
  if (!endpoint) {
    throw new Error("Refresh service unavailable for this server");
  }
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      ...authHeaders(server),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let data: ChainResponse | null = null;
  try {
    data = (await response.json()) as ChainResponse;
  } catch {
    // Non-JSON response handled below.
  }
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || `Create custom group failed (HTTP ${response.status})`);
  }
  return data;
}

export async function deleteCustomGroup(
  server: Server,
  name: string,
): Promise<ChainResponse> {
  const endpoint = buildRefreshEndpoint(server.url, `/custom-groups?name=${encodeURIComponent(name)}`);
  if (!endpoint) {
    throw new Error("Refresh service unavailable for this server");
  }
  const response = await fetch(endpoint, {
    method: "DELETE",
    headers: authHeaders(server),
  });
  let data: ChainResponse | null = null;
  try {
    data = (await response.json()) as ChainResponse;
  } catch {
    // Non-JSON response handled below.
  }
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || `Delete custom group failed (HTTP ${response.status})`);
  }
  return data;
}

export async function addNodesToGroup(
  server: Server,
  payload: AddGroupNodesPayload,
): Promise<ChainResponse> {
  const endpoint = buildRefreshEndpoint(server.url, "/groups/nodes");
  if (!endpoint) {
    throw new Error("Refresh service unavailable for this server");
  }
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      ...authHeaders(server),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let data: ChainResponse | null = null;
  try {
    data = (await response.json()) as ChainResponse;
  } catch {
    // Non-JSON response handled below.
  }
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || `Add nodes failed (HTTP ${response.status})`);
  }
  return data;
}

export async function deleteNodeFromGroup(
  server: Server,
  group: string,
  tag: string,
): Promise<ChainResponse> {
  const endpoint = buildRefreshEndpoint(
    server.url,
    `/groups/nodes?group=${encodeURIComponent(group)}&tag=${encodeURIComponent(tag)}`,
  );
  if (!endpoint) {
    throw new Error("Refresh service unavailable for this server");
  }
  const response = await fetch(endpoint, {
    method: "DELETE",
    headers: authHeaders(server),
  });
  let data: ChainResponse | null = null;
  try {
    data = (await response.json()) as ChainResponse;
  } catch {
    // Non-JSON response handled below.
  }
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || `Delete node failed (HTTP ${response.status})`);
  }
  return data;
}
