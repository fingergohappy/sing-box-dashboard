import { useMemo, useState, type FormEvent } from "react";

import type { Server } from "../api/config";
import {
  addNodesToGroup,
  addSubscription,
  createCustomGroup,
  deleteSubscription,
  type AddStaticNodePayload,
  type AddSubscriptionPayload,
  type ChainResponse,
  type SubscriptionProvider,
  type SubscriptionRefreshResponse,
} from "../api/subscriptions";
import { Icon } from "../components/Icon";
import { Badge, Button, Dialog, Field, IconButton, Spinner, Toggle } from "../components/ui";
import type { Group } from "../gen/daemon/started_service_pb";
import { cx } from "../lib/cx";
import styles from "./GroupsView.module.css";

const SS_METHODS = [
  "aes-256-gcm",
  "aes-128-gcm",
  "chacha20-ietf-poly1305",
  "2022-blake3-aes-256-gcm",
  "2022-blake3-aes-128-gcm",
] as const;

type CreateTab = "subscription" | "custom" | "compose";

export function CreateGroupDialog(props: {
  server: Server;
  initialTab?: CreateTab;
  providers: SubscriptionProvider[];
  groups: Group[];
  isZh: boolean;
  onClose: () => void;
  onSubscriptionChanged: (res: SubscriptionRefreshResponse) => void;
  onChainChanged: (res: ChainResponse, selectTab?: string) => void;
}) {
  const { isZh, providers, groups } = props;
  const [tab, setTab] = useState<CreateTab>(props.initialTab ?? "subscription");
  const [name, setName] = useState("");
  const [groupType, setGroupType] = useState<"urltest" | "selector">("selector");
  const [subUrl, setSubUrl] = useState("");
  const [filterJunk, setFilterJunk] = useState(true);
  const [nodeInputMode, setNodeInputMode] = useState<"uri" | "manual">("uri");
  const [uris, setUris] = useState("");
  const [nodeName, setNodeName] = useState("");
  const [proto, setProto] = useState<"socks5" | "ss">("socks5");
  const [serverHost, setServerHost] = useState("");
  const [port, setPort] = useState("1080");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [method, setMethod] = useState<string>(SS_METHODS[0]);
  const [pickQuery, setPickQuery] = useState("");
  const [pickedTags, setPickedTags] = useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [deletingSub, setDeletingSub] = useState<string | null>(null);
  const [confirmDeleteSub, setConfirmDeleteSub] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const busy = submitting || deletingSub !== null;

  const selectableNodes = useMemo(() => {
    const list: { tag: string; group: string; type: string }[] = [];
    const seen = new Set<string>();
    for (const g of groups) {
      if (g.tag === "AI" || g.tag === "Proxy") continue;
      for (const item of g.items) {
        if (seen.has(item.tag)) continue;
        seen.add(item.tag);
        list.push({
          tag: item.tag,
          group: g.tag === "StaticIP" ? (isZh ? "静态 IP" : "Static IP") : g.tag,
          type: item.type,
        });
      }
    }
    return list;
  }, [groups, isZh]);

  const filteredPickNodes = useMemo(() => {
    const q = pickQuery.trim().toLowerCase();
    if (!q) return selectableNodes.slice(0, 80);
    return selectableNodes
      .filter((n) => `${n.tag} ${n.group} ${n.type}`.toLowerCase().includes(q))
      .slice(0, 80);
  }, [selectableNodes, pickQuery]);

  const togglePick = (tag: string) => {
    setPickedTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg(isZh ? "请输入分组名称" : "Please enter a group name");
      return;
    }

    setErrorMsg(null);
    setSubmitting(true);
    try {
      if (tab === "subscription") {
        const trimmedUrl = subUrl.trim();
        if (!/^https?:\/\//i.test(trimmedUrl)) {
          setErrorMsg(isZh ? "订阅链接需以 http:// 或 https:// 开头" : "URL must start with http:// or https://");
          setSubmitting(false);
          return;
        }
        const payload: AddSubscriptionPayload = {
          name: trimmedName,
          url: trimmedUrl,
          type: groupType,
          filterJunk,
          filterIpv6Only: filterJunk,
        };
        const res = await addSubscription(props.server, payload);
        props.onSubscriptionChanged(res);
        props.onClose();
        return;
      }

      if (tab === "custom") {
        let manualNode: AddStaticNodePayload | undefined;
        let trimmedUris: string | undefined;
        if (nodeInputMode === "uri") {
          trimmedUris = uris.trim();
          if (!trimmedUris) {
            setErrorMsg(isZh ? "请至少粘贴一条节点链接或 sing-box JSON" : "Paste at least one node URI or JSON");
            setSubmitting(false);
            return;
          }
          if (nodeName.trim()) {
            manualNode = { name: nodeName.trim() };
          }
        } else {
          const trimmedServer = serverHost.trim();
          const parsedPort = Number.parseInt(port, 10);
          if (!trimmedServer || !Number.isFinite(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
            setErrorMsg(isZh ? "请填写有效的服务器地址和端口 (1-65535)" : "Enter valid server & port");
            setSubmitting(false);
            return;
          }
          if (proto === "ss" && !password) {
            setErrorMsg(isZh ? "Shadowsocks 节点必须填写密码" : "Password required for Shadowsocks");
            setSubmitting(false);
            return;
          }
          manualNode = {
            name: nodeName.trim() || `${trimmedName}-1`,
            type: proto,
            server: trimmedServer,
            port: parsedPort,
            username: proto === "socks5" ? username.trim() || undefined : undefined,
            password: password || undefined,
            method: proto === "ss" ? method : undefined,
          };
        }

        const res = await createCustomGroup(props.server, {
          name: trimmedName,
          type: groupType,
          uris: trimmedUris,
          manualNode,
        });
        props.onChainChanged(res, trimmedName);
        props.onClose();
        return;
      }

      if (pickedTags.size === 0) {
        setErrorMsg(isZh ? "请至少勾选 1 个已有节点" : "Select at least 1 existing node");
        setSubmitting(false);
        return;
      }
      const res = await createCustomGroup(props.server, {
        name: trimmedName,
        type: groupType,
        existingTags: Array.from(pickedTags),
      });
      props.onChainChanged(res, trimmedName);
      props.onClose();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteSub = async (targetName: string) => {
    if (busy) return;
    if (confirmDeleteSub !== targetName) {
      setConfirmDeleteSub(targetName);
      return;
    }
    setErrorMsg(null);
    setDeletingSub(targetName);
    try {
      const res = await deleteSubscription(props.server, targetName);
      setConfirmDeleteSub(null);
      props.onSubscriptionChanged(res);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setDeletingSub(null);
    }
  };

  return (
    <Dialog onClose={() => !busy && props.onClose()} className={styles.manageDialog}>
      <div className={styles.subDialogHead}>
        <h3>{isZh ? "新建分组 / 添加机场" : "New Group / Add Subscription"}</h3>
        <IconButton aria-label={isZh ? "关闭" : "Close"} disabled={busy} onClick={props.onClose}>
          <Icon name="close" size={18} />
        </IconButton>
      </div>

      <div className={styles.dialogTabs} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "subscription"}
          className={cx(styles.dialogTab, tab === "subscription" && styles.dialogTabActive)}
          disabled={busy}
          onClick={() => {
            setTab("subscription");
            setGroupType("urltest");
            setErrorMsg(null);
          }}
        >
          {isZh ? "机场订阅" : "Subscription"}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "custom"}
          className={cx(styles.dialogTab, tab === "custom" && styles.dialogTabActive)}
          disabled={busy}
          onClick={() => {
            setTab("custom");
            setGroupType("selector");
            setErrorMsg(null);
          }}
        >
          {isZh ? "自建节点分组" : "Custom Nodes"}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "compose"}
          className={cx(styles.dialogTab, tab === "compose" && styles.dialogTabActive)}
          disabled={busy}
          onClick={() => {
            setTab("compose");
            setGroupType("selector");
            setErrorMsg(null);
          }}
        >
          {isZh ? "组合已有节点" : "Compose Existing"}
        </button>
      </div>

      <p className={styles.subDialogHint}>
        {tab === "subscription"
          ? isZh
            ? "粘贴机场订阅链接（支持 Clash YAML / Base64 / sing-box），自动转换并加入顶部链式与下方分组。"
            : "Paste Clash YAML, Base64 URI, or sing-box JSON subscription URL."
          : tab === "custom"
            ? isZh
              ? "创建一个独立分组（如单节点机场、自建 VPS 池），批量粘贴节点链接或手动填写，自动参与链式编排。"
              : "Create a custom group from pasted node URIs or manual config."
            : isZh
              ? "从现有机场与静态 IP 中跨组挑选节点，聚合成一个独立分组（支持手动选或自动测速）。"
              : "Pick nodes across existing groups to compose a new custom group."}
      </p>

      <form className={styles.subForm} onSubmit={(e) => void handleSubmit(e)}>
        <Field label={tab === "subscription" ? (isZh ? "机场名称" : "Airport Name") : isZh ? "分组名称" : "Group Name"}>
          <input
            type="text"
            className="input"
            value={name}
            disabled={busy}
            placeholder={
              tab === "subscription"
                ? isZh
                  ? "例如：MyAirport"
                  : "e.g. MyAirport"
                : isZh
                  ? "例如：自建美国 / 公司专线"
                  : "e.g. MyVPS"
            }
            onChange={(e) => setName(e.target.value)}
          />
        </Field>

        <div className={styles.subModeRow}>
          <span className={styles.subModeLabel}>{isZh ? "分组模式" : "Group Mode"}</span>
          <div className={styles.subModePills}>
            <button
              type="button"
              className={cx(styles.subModeBtn, groupType === "selector" && styles.subModeBtnActive)}
              disabled={busy}
              onClick={() => setGroupType("selector")}
            >
              {isZh ? "手动选节点 (Selector)" : "Manual (Selector)"}
            </button>
            <button
              type="button"
              className={cx(styles.subModeBtn, groupType === "urltest" && styles.subModeBtnActive)}
              disabled={busy}
              onClick={() => setGroupType("urltest")}
            >
              {isZh ? "自动测速 (URLTest)" : "Auto (URLTest)"}
            </button>
          </div>
        </div>

        {tab === "subscription" && (
          <>
            <Field label={isZh ? "订阅链接" : "Subscription URL"}>
              <input
                type="url"
                className="input"
                value={subUrl}
                disabled={busy}
                placeholder="https://..."
                onChange={(e) => setSubUrl(e.target.value)}
              />
            </Field>
            <Toggle
              label={isZh ? "自动过滤无效提示节点与纯 IPv6" : "Filter info/junk nodes & IPv6-only"}
              value={filterJunk}
              disabled={busy}
              onChange={setFilterJunk}
            />
          </>
        )}

        {tab === "custom" && (
          <>
            <div className={styles.subModeRow}>
              <span className={styles.subModeLabel}>{isZh ? "节点来源" : "Node Input"}</span>
              <div className={styles.subModePills}>
                <button
                  type="button"
                  className={cx(styles.subModeBtn, nodeInputMode === "uri" && styles.subModeBtnActive)}
                  disabled={busy}
                  onClick={() => setNodeInputMode("uri")}
                >
                  {isZh ? "粘贴链接 / JSON（支持多行）" : "Paste URIs / JSON"}
                </button>
                <button
                  type="button"
                  className={cx(styles.subModeBtn, nodeInputMode === "manual" && styles.subModeBtnActive)}
                  disabled={busy}
                  onClick={() => setNodeInputMode("manual")}
                >
                  {isZh ? "手动填写单节点" : "Manual Single Node"}
                </button>
              </div>
            </div>
            {nodeInputMode === "uri" ? (
              <>
                <Field label={isZh ? "节点链接（每行一条，支持 ss / socks5 / vless / trojan / hy2 / vmess / tuic）" : "Node URIs (one per line)"}>
                  <textarea
                    className={cx("input", styles.staticTextarea)}
                    rows={4}
                    value={uris}
                    disabled={busy}
                    placeholder="socks5://user:pass@1.2.3.4:1080#Node1&#10;ss://..."
                    onChange={(e) => setUris(e.target.value)}
                  />
                </Field>
                <Field label={isZh ? "单节点自定义名称（可选，仅粘贴 1 条链接时生效）" : "Custom Node Name (optional)"}>
                  <input
                    type="text"
                    className="input"
                    value={nodeName}
                    disabled={busy}
                    placeholder={isZh ? "默认取链接 # 后备注名" : "Defaults to URI fragment"}
                    onChange={(e) => setNodeName(e.target.value)}
                  />
                </Field>
              </>
            ) : (
              <>
                <div className={styles.subModeRow}>
                  <span className={styles.subModeLabel}>{isZh ? "协议" : "Protocol"}</span>
                  <div className={styles.subModePills}>
                    <button
                      type="button"
                      className={cx(styles.subModeBtn, proto === "socks5" && styles.subModeBtnActive)}
                      disabled={busy}
                      onClick={() => setProto("socks5")}
                    >
                      SOCKS5
                    </button>
                    <button
                      type="button"
                      className={cx(styles.subModeBtn, proto === "ss" && styles.subModeBtnActive)}
                      disabled={busy}
                      onClick={() => setProto("ss")}
                    >
                      Shadowsocks
                    </button>
                  </div>
                </div>
                <Field label={isZh ? "节点名称" : "Node Name"}>
                  <input
                    type="text"
                    className="input"
                    value={nodeName}
                    disabled={busy}
                    placeholder={isZh ? "例如：us-node-1" : "e.g. us-node-1"}
                    onChange={(e) => setNodeName(e.target.value)}
                  />
                </Field>
                <div className={styles.staticTwoCol}>
                  <Field label={isZh ? "服务器地址" : "Server"}>
                    <input
                      type="text"
                      className="input"
                      value={serverHost}
                      disabled={busy}
                      placeholder="1.2.3.4"
                      onChange={(e) => setServerHost(e.target.value)}
                    />
                  </Field>
                  <Field label={isZh ? "端口" : "Port"}>
                    <input
                      type="number"
                      className="input"
                      value={port}
                      disabled={busy}
                      min={1}
                      max={65535}
                      onChange={(e) => setPort(e.target.value)}
                    />
                  </Field>
                </div>
                {proto === "socks5" ? (
                  <div className={styles.staticTwoCol}>
                    <Field label={isZh ? "用户名（可选）" : "Username (optional)"}>
                      <input type="text" className="input" value={username} disabled={busy} onChange={(e) => setUsername(e.target.value)} />
                    </Field>
                    <Field label={isZh ? "密码（可选）" : "Password (optional)"}>
                      <input type="password" className="input" value={password} disabled={busy} onChange={(e) => setPassword(e.target.value)} />
                    </Field>
                  </div>
                ) : (
                  <div className={styles.staticTwoCol}>
                    <Field label={isZh ? "加密方式" : "Cipher"}>
                      <select className={styles.hopSelect} value={method} disabled={busy} onChange={(e) => setMethod(e.target.value)}>
                        {SS_METHODS.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={isZh ? "密码" : "Password"}>
                      <input type="password" className="input" value={password} disabled={busy} onChange={(e) => setPassword(e.target.value)} />
                    </Field>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {tab === "compose" && (
          <div className={styles.composePicker}>
            <div className={styles.composeHead}>
              <input
                type="search"
                className="input"
                value={pickQuery}
                disabled={busy}
                placeholder={isZh ? "搜索要加入分组的节点..." : "Search nodes to include..."}
                onChange={(e) => setPickQuery(e.target.value)}
              />
              <Badge tone={pickedTags.size > 0 ? "accent" : "neutral"}>
                {isZh ? `已选 ${pickedTags.size}` : `${pickedTags.size} selected`}
              </Badge>
            </div>
            <div className={styles.composeList}>
              {filteredPickNodes.map((n) => {
                const checked = pickedTags.has(n.tag);
                return (
                  <button
                    key={n.tag}
                    type="button"
                    className={cx(styles.composeItem, checked && styles.composeItemSelected)}
                    onClick={() => togglePick(n.tag)}
                  >
                    <span className={styles.composeItemName}>{n.tag}</span>
                    <span className={styles.composeItemMeta}>{n.group}</span>
                    {checked && <Icon name="check" size={14} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {errorMsg && <div className={styles.subError}>{errorMsg}</div>}
        <div className={styles.subFormActions}>
          <Button type="button" disabled={busy} onClick={props.onClose}>
            {isZh ? "取消" : "Cancel"}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {submitting ? <Spinner /> : <Icon name="add" size={16} />}
            {submitting
              ? isZh
                ? "保存并应用..."
                : "Applying..."
              : tab === "subscription"
                ? isZh
                  ? "添加并转换订阅"
                  : "Add & Convert"
                : isZh
                  ? "创建分组"
                  : "Create Group"}
          </Button>
        </div>
      </form>

      {tab === "subscription" && providers.length > 0 && (
        <div className={styles.subListSection}>
          <div className={styles.subListTitle}>
            {isZh ? `当前订阅 (${providers.length})` : `Current Subscriptions (${providers.length})`}
          </div>
          <div className={styles.subList}>
            {providers.map((p) => {
              const isDeleting = deletingSub === p.name;
              const isConfirming = confirmDeleteSub === p.name;
              return (
                <div key={p.name} className={styles.subListItem}>
                  <div className={styles.subListInfo}>
                    <span className={styles.subListName}>{p.name}</span>
                    <Badge tone="neutral">{p.type === "selector" ? "Selector" : "URLTest"}</Badge>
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
                    onClick={() => void handleDeleteSub(p.name)}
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

export function AddNodesDialog(props: {
  server: Server;
  targetGroup: string;
  targetDisplayName: string;
  isCustomGroup: boolean;
  groups: Group[];
  isZh: boolean;
  onClose: () => void;
  onChanged: (res: ChainResponse) => void;
}) {
  const { isZh, targetGroup, targetDisplayName, isCustomGroup, groups } = props;
  const [inputMode, setInputMode] = useState<"uri" | "manual" | "existing">("uri");
  const [uris, setUris] = useState("");
  const [nodeName, setNodeName] = useState("");
  const [proto, setProto] = useState<"socks5" | "ss">("socks5");
  const [serverHost, setServerHost] = useState("");
  const [port, setPort] = useState("1080");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [method, setMethod] = useState<string>(SS_METHODS[0]);
  const [pickQuery, setPickQuery] = useState("");
  const [pickedTags, setPickedTags] = useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const existingInTarget = useMemo(() => {
    const g = groups.find((x) => x.tag === targetGroup);
    return new Set((g?.items ?? []).map((it) => it.tag));
  }, [groups, targetGroup]);

  const selectableNodes = useMemo(() => {
    if (!isCustomGroup) return [];
    const list: { tag: string; group: string; type: string }[] = [];
    const seen = new Set<string>();
    for (const g of groups) {
      if (g.tag === "AI" || g.tag === "Proxy" || g.tag === targetGroup) continue;
      for (const item of g.items) {
        if (seen.has(item.tag) || existingInTarget.has(item.tag)) continue;
        seen.add(item.tag);
        list.push({
          tag: item.tag,
          group: g.tag === "StaticIP" ? (isZh ? "静态 IP" : "Static IP") : g.tag,
          type: item.type,
        });
      }
    }
    return list;
  }, [groups, targetGroup, isCustomGroup, existingInTarget, isZh]);

  const filteredPickNodes = useMemo(() => {
    const q = pickQuery.trim().toLowerCase();
    if (!q) return selectableNodes.slice(0, 80);
    return selectableNodes
      .filter((n) => `${n.tag} ${n.group} ${n.type}`.toLowerCase().includes(q))
      .slice(0, 80);
  }, [selectableNodes, pickQuery]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      if (inputMode === "existing") {
        if (pickedTags.size === 0) {
          setErrorMsg(isZh ? "请至少勾选 1 个节点" : "Select at least 1 node");
          setSubmitting(false);
          return;
        }
        const res = await addNodesToGroup(props.server, {
          group: targetGroup,
          existingTags: Array.from(pickedTags),
        });
        props.onChanged(res);
        props.onClose();
        return;
      }

      if (inputMode === "uri") {
        const trimmed = uris.trim();
        if (!trimmed) {
          setErrorMsg(isZh ? "请粘贴节点链接或 sing-box JSON" : "Paste node URI(s) or JSON");
          setSubmitting(false);
          return;
        }
        const res = await addNodesToGroup(props.server, {
          group: targetGroup,
          uris: trimmed,
          manualNode: nodeName.trim() ? { name: nodeName.trim() } : undefined,
        });
        props.onChanged(res);
        props.onClose();
        return;
      }

      const trimmedServer = serverHost.trim();
      const parsedPort = Number.parseInt(port, 10);
      if (!nodeName.trim()) {
        setErrorMsg(isZh ? "请输入节点名称" : "Please enter node name");
        setSubmitting(false);
        return;
      }
      if (!trimmedServer || !Number.isFinite(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        setErrorMsg(isZh ? "请填写有效的服务器地址和端口 (1-65535)" : "Enter valid server & port");
        setSubmitting(false);
        return;
      }
      if (proto === "ss" && !password) {
        setErrorMsg(isZh ? "Shadowsocks 节点必须填写密码" : "Password required for Shadowsocks");
        setSubmitting(false);
        return;
      }
      const res = await addNodesToGroup(props.server, {
        group: targetGroup,
        manualNode: {
          name: nodeName.trim(),
          type: proto,
          server: trimmedServer,
          port: parsedPort,
          username: proto === "socks5" ? username.trim() || undefined : undefined,
          password: password || undefined,
          method: proto === "ss" ? method : undefined,
        },
      });
      props.onChanged(res);
      props.onClose();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog onClose={() => !submitting && props.onClose()} className={styles.manageDialog}>
      <div className={styles.subDialogHead}>
        <h3>{isZh ? `向「${targetDisplayName}」添加节点` : `Add Nodes to ${targetDisplayName}`}</h3>
        <IconButton aria-label={isZh ? "关闭" : "Close"} disabled={submitting} onClick={props.onClose}>
          <Icon name="close" size={18} />
        </IconButton>
      </div>

      <div className={styles.dialogTabs} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={inputMode === "uri"}
          className={cx(styles.dialogTab, inputMode === "uri" && styles.dialogTabActive)}
          disabled={submitting}
          onClick={() => {
            setInputMode("uri");
            setErrorMsg(null);
          }}
        >
          {isZh ? "粘贴链接 / JSON" : "Paste URIs"}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={inputMode === "manual"}
          className={cx(styles.dialogTab, inputMode === "manual" && styles.dialogTabActive)}
          disabled={submitting}
          onClick={() => {
            setInputMode("manual");
            setErrorMsg(null);
          }}
        >
          {isZh ? "手动填写" : "Manual"}
        </button>
        {isCustomGroup && (
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === "existing"}
            className={cx(styles.dialogTab, inputMode === "existing" && styles.dialogTabActive)}
            disabled={submitting}
            onClick={() => {
              setInputMode("existing");
              setErrorMsg(null);
            }}
          >
            {isZh ? "挑入已有节点" : "Pick Existing"}
          </button>
        )}
      </div>

      <form className={styles.subForm} onSubmit={(e) => void handleSubmit(e)}>
        {inputMode === "uri" && (
          <>
            <Field label={isZh ? "节点链接（支持多行批量导入）" : "Node URIs (multi-line supported)"}>
              <textarea
                className={cx("input", styles.staticTextarea)}
                rows={4}
                value={uris}
                disabled={submitting}
                placeholder="socks5://user:pass@1.2.3.4:1080#MyVPS&#10;ss://..."
                onChange={(e) => setUris(e.target.value)}
              />
            </Field>
            <Field label={isZh ? "自定义名称（可选，仅单条链接时生效）" : "Custom Name (optional)"}>
              <input
                type="text"
                className="input"
                value={nodeName}
                disabled={submitting}
                placeholder={isZh ? "默认取链接 # 后名称" : "Defaults to URI fragment"}
                onChange={(e) => setNodeName(e.target.value)}
              />
            </Field>
          </>
        )}

        {inputMode === "manual" && (
          <>
            <div className={styles.subModeRow}>
              <span className={styles.subModeLabel}>{isZh ? "协议" : "Protocol"}</span>
              <div className={styles.subModePills}>
                <button
                  type="button"
                  className={cx(styles.subModeBtn, proto === "socks5" && styles.subModeBtnActive)}
                  disabled={submitting}
                  onClick={() => setProto("socks5")}
                >
                  SOCKS5
                </button>
                <button
                  type="button"
                  className={cx(styles.subModeBtn, proto === "ss" && styles.subModeBtnActive)}
                  disabled={submitting}
                  onClick={() => setProto("ss")}
                >
                  Shadowsocks
                </button>
              </div>
            </div>
            <Field label={isZh ? "节点名称" : "Node Name"}>
              <input type="text" className="input" value={nodeName} disabled={submitting} placeholder="us-vps" onChange={(e) => setNodeName(e.target.value)} />
            </Field>
            <div className={styles.staticTwoCol}>
              <Field label={isZh ? "服务器地址" : "Server"}>
                <input type="text" className="input" value={serverHost} disabled={submitting} placeholder="1.2.3.4" onChange={(e) => setServerHost(e.target.value)} />
              </Field>
              <Field label={isZh ? "端口" : "Port"}>
                <input type="number" className="input" value={port} disabled={submitting} min={1} max={65535} onChange={(e) => setPort(e.target.value)} />
              </Field>
            </div>
            {proto === "socks5" ? (
              <div className={styles.staticTwoCol}>
                <Field label={isZh ? "用户名（可选）" : "Username"}>
                  <input type="text" className="input" value={username} disabled={submitting} onChange={(e) => setUsername(e.target.value)} />
                </Field>
                <Field label={isZh ? "密码（可选）" : "Password"}>
                  <input type="password" className="input" value={password} disabled={submitting} onChange={(e) => setPassword(e.target.value)} />
                </Field>
              </div>
            ) : (
              <div className={styles.staticTwoCol}>
                <Field label={isZh ? "加密方式" : "Cipher"}>
                  <select className={styles.hopSelect} value={method} disabled={submitting} onChange={(e) => setMethod(e.target.value)}>
                    {SS_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={isZh ? "密码" : "Password"}>
                  <input type="password" className="input" value={password} disabled={submitting} onChange={(e) => setPassword(e.target.value)} />
                </Field>
              </div>
            )}
          </>
        )}

        {inputMode === "existing" && (
          <div className={styles.composePicker}>
            <div className={styles.composeHead}>
              <input
                type="search"
                className="input"
                value={pickQuery}
                disabled={submitting}
                placeholder={isZh ? "搜索已有节点..." : "Search existing nodes..."}
                onChange={(e) => setPickQuery(e.target.value)}
              />
              <Badge tone={pickedTags.size > 0 ? "accent" : "neutral"}>
                {isZh ? `已选 ${pickedTags.size}` : `${pickedTags.size} selected`}
              </Badge>
            </div>
            <div className={styles.composeList}>
              {filteredPickNodes.map((n) => {
                const checked = pickedTags.has(n.tag);
                return (
                  <button
                    key={n.tag}
                    type="button"
                    className={cx(styles.composeItem, checked && styles.composeItemSelected)}
                    onClick={() => {
                      setPickedTags((prev) => {
                        const next = new Set(prev);
                        if (next.has(n.tag)) next.delete(n.tag);
                        else next.add(n.tag);
                        return next;
                      });
                    }}
                  >
                    <span className={styles.composeItemName}>{n.tag}</span>
                    <span className={styles.composeItemMeta}>{n.group}</span>
                    {checked && <Icon name="check" size={14} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {errorMsg && <div className={styles.subError}>{errorMsg}</div>}
        <div className={styles.subFormActions}>
          <Button type="button" disabled={submitting} onClick={props.onClose}>
            {isZh ? "取消" : "Cancel"}
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting ? <Spinner /> : <Icon name="add" size={16} />}
            {submitting ? (isZh ? "添加并应用..." : "Adding...") : isZh ? "确认添加" : "Add Nodes"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ConfirmDeleteDialog(props: {
  title: string;
  description: string;
  busy: boolean;
  error?: string | null;
  isZh: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { isZh } = props;
  return (
    <Dialog onClose={() => !props.busy && props.onCancel()} className={styles.confirmDialog}>
      <div className={styles.subDialogHead}>
        <h3>{props.title}</h3>
        <IconButton aria-label={isZh ? "关闭" : "Close"} disabled={props.busy} onClick={props.onCancel}>
          <Icon name="close" size={18} />
        </IconButton>
      </div>
      <p className={styles.confirmDesc}>{props.description}</p>
      {props.error && <div className={styles.subError}>{props.error}</div>}
      <div className={styles.subFormActions}>
        <Button type="button" disabled={props.busy} onClick={props.onCancel}>
          {isZh ? "取消" : "Cancel"}
        </Button>
        <Button type="button" variant="danger" disabled={props.busy} onClick={props.onConfirm}>
          {props.busy ? <Spinner /> : <Icon name="delete" size={15} />}
          {props.busy ? (isZh ? "删除中..." : "Deleting...") : isZh ? "确认删除" : "Delete"}
        </Button>
      </div>
    </Dialog>
  );
}
