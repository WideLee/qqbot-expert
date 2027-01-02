import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Bot, MessageSquare, RefreshCw, User, Users } from 'lucide-react';
import {
  AppButton,
  AppCard,
  AppEmptyState,
  AppPillTabs,
  AppStatusBadge,
  SearchInput,
  TopBar,
  usePluginSlots,
} from '@/components/index';
import { PluginErrorBoundary } from '@/components/PluginErrorBoundary';

interface ConversationItem {
  sceneType: 'group' | 'c2c';
  sceneId: string;
  name: string;
  avatar?: string;
  active: boolean;
  recvScope?: 'all' | 'at_only' | 'unknown';
  proactiveEnabled?: boolean;
  isFriend?: boolean;
  messageCount: number;
  memberCount?: number;
  lastMessagePreview: string;
  lastActiveAt: string;
  syncedAt?: string | null;
}

interface ChatMessageItem {
  id: string;
  sceneType: 'group' | 'c2c';
  sceneId: string;
  direction: 'inbound' | 'outbound';
  senderRole: 'user' | 'member' | 'bot';
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  isAtBot: boolean;
  msgType: number;
  content: string;
  mediaUrl?: string;
  buttons?: string[];
  createdAt: string;
}

interface GroupMemberItem {
  groupOpenid: string;
  memberOpenid: string;
  nickname: string;
  avatar?: string;
  role: string;
  active: boolean;
  messageCount: number;
  lastActiveAt: string;
  syncedAt?: string | null;
}

interface UserProfileItem {
  userOpenid: string;
  nickname: string;
  avatar?: string;
  isFriend: boolean;
  firstSeenAt: string;
  lastActiveAt: string;
  messageCount: number;
  syncedAt?: string | null;
}

interface GroupDetailItem {
  groupOpenid: string;
  name: string;
  active: boolean;
  recvScope: string;
  proactiveEnabled: boolean;
  adminPermissions: {
    remove_member: boolean;
    recall_others_message: boolean;
    at_all_members: boolean;
  };
  messageCount: number;
  lastActiveAt: string;
}

const FILTER_TABS = [
  { value: 'all', label: '全部' },
  { value: 'group', label: '群聊' },
  { value: 'c2c', label: '单聊' },
] as const;

const ROLE_LABEL: Record<string, string> = {
  owner: '群主',
  admin: '管理员',
  member: '成员',
};

const Avatar: React.FC<{ name: string; src?: string; kind?: 'group' | 'c2c' | 'bot'; size?: number }> = ({
  name,
  src,
  kind = 'c2c',
  size = 32,
}) => {
  if (src) {
    return (
      <img
        src={src}
        alt={name}
        className="avatar-circle"
        style={{ width: size, height: size, objectFit: 'cover' }}
      />
    );
  }
  const ch = kind === 'bot' ? null : (name || '?').slice(0, 1);
  return (
    <span
      className={`avatar-circle ${kind}`}
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.42)) }}
    >
      {kind === 'bot' ? <Bot size={Math.round(size * 0.52)} /> : kind === 'group' ? <Users size={Math.round(size * 0.48)} /> : ch}
    </span>
  );
};

export const ConversationsPage: React.FC = () => {
  const { messageRenderers } = usePluginSlots();
  const [filter, setFilter] = useState<(typeof FILTER_TABS)[number]['value']>('all');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<ConversationItem[]>([]);
  const [selected, setSelected] = useState<ConversationItem | null>(null);
  const [subTab, setSubTab] = useState<'chat' | 'profile'>('chat');
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [members, setMembers] = useState<GroupMemberItem[]>([]);
  const [groupDetail, setGroupDetail] = useState<GroupDetailItem | null>(null);
  const [userDetail, setUserDetail] = useState<UserProfileItem | null>(null);
  const [syncing, setSyncing] = useState(false);

  const loadList = useCallback(() => {
    const qs = new URLSearchParams({ type: filter });
    if (query.trim()) qs.set('q', query.trim());
    void fetch(`/api/conversations?${qs.toString()}`)
      .then((r) => r.json())
      .then((j: { items: ConversationItem[] }) => {
        const list = j.items ?? [];
        setItems(list);
        setSelected((prev) => {
          if (prev && list.some((i) => i.sceneType === prev.sceneType && i.sceneId === prev.sceneId)) {
            return list.find((i) => i.sceneType === prev.sceneType && i.sceneId === prev.sceneId) ?? null;
          }
          return list[0] ?? null;
        });
      })
      .catch(() => {});
  }, [filter, query]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  const loadSelected = useCallback((conv: ConversationItem | null) => {
    if (!conv) {
      setMessages([]);
      setMembers([]);
      setGroupDetail(null);
      setUserDetail(null);
      return;
    }
    const base = `/api/conversations/${conv.sceneType}/${encodeURIComponent(conv.sceneId)}`;
    void fetch(`${base}/messages?limit=150`)
      .then((r) => r.json())
      .then((j: { items: ChatMessageItem[] }) => setMessages(j.items ?? []))
      .catch(() => {});
    void fetch(`${base}/detail`)
      .then((r) => r.json())
      .then((j: { group?: GroupDetailItem; members?: GroupMemberItem[]; user?: UserProfileItem }) => {
        setGroupDetail(j.group ?? null);
        setMembers(j.members ?? []);
        setUserDetail(j.user ?? null);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadSelected(selected);
  }, [selected, loadSelected]);

  const handleSync = async () => {
    if (!selected) return;
    setSyncing(true);
    try {
      await fetch(`/api/conversations/${selected.sceneType}/${encodeURIComponent(selected.sceneId)}/sync`, {
        method: 'POST',
      });
      loadList();
      loadSelected(selected);
    } finally {
      setSyncing(false);
    }
  };

  const detailTabOptions = useMemo(
    () =>
      selected?.sceneType === 'group'
        ? [
            { value: 'chat' as const, label: `对话记录 (${messages.length})` },
            { value: 'profile' as const, label: `群成员与开关 (${members.length})` },
          ]
        : [
            { value: 'chat' as const, label: `对话记录 (${messages.length})` },
            { value: 'profile' as const, label: '用户资料' },
          ],
    [selected?.sceneType, messages.length, members.length],
  );

  return (
    <>
      <TopBar
        title="会话管理"
        badge={<AppStatusBadge tone="neutral" label={`${items.length} 个会话`} />}
        actions={
          <AppButton variant="outline" size="small" onClick={() => { loadList(); loadSelected(selected); }}>
            <RefreshCw size={13} />
            刷新
          </AppButton>
        }
      />

      <div className="workspace-body">
        <div className="conv-shell">
          <aside className="conv-sidebar">
            <div className="conv-sidebar-head">
              <AppPillTabs value={filter} options={[...FILTER_TABS]} onChange={setFilter} />
              <SearchInput value={query} onChange={setQuery} placeholder="搜群名 / 用户 / ID" />
            </div>

            <div className="conv-list">
              {items.length === 0 ? (
                <div style={{ padding: 16 }}>
                  <AppEmptyState
                    framed={false}
                    icon={<MessageSquare size={20} />}
                    title="暂无会话"
                    description="收到单聊或群消息后自动出现在这里。"
                  />
                </div>
              ) : (
                items.map((item) => {
                  const active = selected?.sceneType === item.sceneType && selected?.sceneId === item.sceneId;
                  return (
                    <button
                      key={`${item.sceneType}:${item.sceneId}`}
                      type="button"
                      className={`conv-item ${active ? 'active' : ''}`}
                      onClick={() => {
                        setSelected(item);
                        setSubTab('chat');
                      }}
                    >
                      <Avatar name={item.name} src={item.avatar} kind={item.sceneType} size={34} />
                      <div className="conv-item-body">
                        <div className="conv-item-top">
                          <span className="conv-item-name">{item.name}</span>
                          <span className="conv-item-time tabular-nums">
                            {new Date(item.lastActiveAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                        <div className="conv-item-preview">{item.lastMessagePreview}</div>
                        <div className="conv-item-meta">
                          <span>{item.sceneType === 'group' ? '群聊' : '单聊'}</span>
                          <span>·</span>
                          <span className="tabular-nums">{item.messageCount} 条</span>
                          {item.sceneType === 'group' && item.memberCount ? (
                            <>
                              <span>·</span>
                              <span className="tabular-nums">{item.memberCount} 人</span>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          <section className="conv-main">
            {!selected ? (
              <div style={{ padding: 36 }}>
                <AppEmptyState
                  framed={false}
                  icon={<MessageSquare size={24} />}
                  title="选择一个会话"
                  description="查看单聊/群聊对话记录、机器人回复与成员资料。"
                />
              </div>
            ) : (
              <>
                <div className="conv-main-head">
                  <div className="conv-head-left">
                    <Avatar name={selected.name} src={selected.avatar} kind={selected.sceneType} size={32} />
                    <div style={{ minWidth: 0 }}>
                      <div className="conv-head-title">
                        <span>{selected.name}</span>
                        <AppStatusBadge
                          tone={selected.sceneType === 'group' ? 'info' : 'neutral'}
                          label={selected.sceneType === 'group' ? '群聊' : '单聊'}
                        />
                      </div>
                      <div className="mono-text" style={{ color: 'var(--ds-icon-muted)', fontSize: 11 }}>
                        {selected.sceneId}
                      </div>
                    </div>
                  </div>
                  <div className="row-actions">
                    <AppButton variant="outline" size="small" disabled={syncing} onClick={() => void handleSync()}>
                      <RefreshCw size={12} />
                      {syncing ? '同步中…' : selected.sceneType === 'group' ? '同步群资料' : '同步用户信息'}
                    </AppButton>
                  </div>
                </div>

                <div className="conv-subtabs">
                  <AppPillTabs value={subTab} options={detailTabOptions} onChange={setSubTab} />
                </div>

                {subTab === 'chat' ? (
                  <div className="chat-feed">
                    {messages.length === 0 ? (
                      <AppEmptyState
                        framed={false}
                        icon={<MessageSquare size={22} />}
                        title="暂无同步到的对话记录"
                        description="开启「获取群内全部消息」后，普通群聊、@消息与机器人回复都会自动归档在此。"
                      />
                    ) : (
                      messages.map((m) => {
                        const isBot = m.direction === 'outbound';
                        return (
                          <div key={m.id} className={`chat-row ${isBot ? 'outbound' : 'inbound'}`}>
                            {!isBot && (
                              <Avatar name={m.senderName} src={m.senderAvatar} kind="c2c" size={28} />
                            )}
                            <div className="chat-bubble-wrap">
                              <div className={`chat-sender ${isBot ? 'right' : ''}`}>
                                <span>{m.senderName}</span>
                                {!isBot && m.sceneType === 'group' && (
                                  <span className={`chat-tag ${m.isAtBot ? 'at' : ''}`}>
                                    {m.isAtBot ? '@机器人' : '群消息'}
                                  </span>
                                )}
                                {!isBot && m.msgType === 104 && (
                                  <span className="chat-tag nudge">戳一戳</span>
                                )}
                                <span className="tabular-nums" style={{ color: 'var(--ds-icon-muted)' }}>
                                  {new Date(m.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                                </span>
                              </div>
                              <div className={`chat-bubble ${isBot ? 'bot' : 'user'}`}>
                                {(() => {
                                  const customRenderer = messageRenderers.find((r) => {
                                    try {
                                      return r.match(m);
                                    } catch {
                                      return false;
                                    }
                                  });
                                  if (customRenderer) {
                                    const CustomComp = customRenderer.component;
                                    return (
                                      <PluginErrorBoundary pluginId={customRenderer.id}>
                                        <CustomComp message={m} />
                                      </PluginErrorBoundary>
                                    );
                                  }
                                  return <div className="chat-text">{m.content}</div>;
                                })()}
                                {m.mediaUrl && (
                                  <a href={m.mediaUrl} target="_blank" rel="noreferrer" className="chat-media-link">
                                    <img src={m.mediaUrl} alt="机器人发送的图片" className="chat-media-img" />
                                  </a>
                                )}
                                {m.buttons && m.buttons.length > 0 && (
                                  <div className="chat-buttons">
                                    {m.buttons.map((label, idx) => (
                                      <span key={idx} className="chat-button-chip">
                                        {label}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                            {isBot && <Avatar name="Bot" kind="bot" size={28} />}
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : selected.sceneType === 'group' ? (
                  <div className="conv-profile-body">
                    {groupDetail && (
                      <div className="group-status-strip">
                        <div className="kv-chip">
                          <span className="kv-key">消息范围</span>
                          <AppStatusBadge
                            tone={groupDetail.recvScope === 'all' ? 'success' : 'neutral'}
                            label={groupDetail.recvScope === 'all' ? '全量消息' : groupDetail.recvScope === 'at_only' ? '仅 @' : '待检测'}
                          />
                        </div>
                        <div className="kv-chip">
                          <span className="kv-key">主动发言</span>
                          <AppStatusBadge
                            tone={groupDetail.proactiveEnabled ? 'success' : 'warning'}
                            label={groupDetail.proactiveEnabled ? '已开启' : '未开启'}
                          />
                        </div>
                        <div className="kv-chip">
                          <span className="kv-key">管理权限</span>
                          <span style={{ fontSize: 12, fontWeight: 500 }}>
                            {[
                              groupDetail.adminPermissions.recall_others_message ? '撤回' : '',
                              groupDetail.adminPermissions.at_all_members ? '@全体' : '',
                              groupDetail.adminPermissions.remove_member ? '移人' : '',
                            ]
                              .filter(Boolean)
                              .join(' · ') || '普通成员'}
                          </span>
                        </div>
                      </div>
                    )}

                    <AppCard flush title={`群成员（${members.length}）`}>
                      {members.length === 0 ? (
                        <div style={{ padding: 20 }}>
                          <AppEmptyState
                            framed={false}
                            icon={<Users size={20} />}
                            title="暂无成员数据"
                            description="点击右上角「同步群资料」异步拉取成员列表，或在成员发言后自动收录。"
                          />
                        </div>
                      ) : (
                        <div className="app-table-wrap">
                          <table className="app-table">
                            <thead>
                              <tr>
                                <th>成员</th>
                                <th>角色</th>
                                <th>发言数</th>
                                <th>最近活跃</th>
                              </tr>
                            </thead>
                            <tbody>
                              {members.map((mem) => (
                                <tr key={mem.memberOpenid}>
                                  <td>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                      <Avatar name={mem.nickname} src={mem.avatar} kind="c2c" size={26} />
                                      <div>
                                        <div style={{ fontWeight: 500 }}>{mem.nickname}</div>
                                        <div className="mono-text" style={{ color: 'var(--ds-icon-muted)', fontSize: 11 }}>
                                          {mem.memberOpenid}
                                        </div>
                                      </div>
                                    </div>
                                  </td>
                                  <td>
                                    <AppStatusBadge
                                      tone={mem.role === 'owner' ? 'warning' : mem.role === 'admin' ? 'info' : 'neutral'}
                                      label={ROLE_LABEL[mem.role] ?? mem.role}
                                    />
                                  </td>
                                  <td className="tabular-nums">{mem.messageCount}</td>
                                  <td className="tabular-nums" style={{ color: 'var(--ds-muted)', whiteSpace: 'nowrap' }}>
                                    {new Date(mem.lastActiveAt).toLocaleString('zh-CN')}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </AppCard>
                  </div>
                ) : (
                  <div className="conv-profile-body">
                    <AppCard title="用户资料">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 14 }}>
                        <Avatar name={userDetail?.nickname ?? selected.name} src={userDetail?.avatar} kind="c2c" size={48} />
                        <div>
                          <div style={{ fontSize: 15, fontWeight: 600 }}>{userDetail?.nickname ?? selected.name}</div>
                          <div className="mono-text" style={{ color: 'var(--ds-icon-muted)' }}>
                            {selected.sceneId}
                          </div>
                        </div>
                      </div>
                      <div className="kv-list">
                        <div className="kv-row">
                          <span className="kv-key">好友状态</span>
                          <AppStatusBadge
                            tone={userDetail?.isFriend ? 'success' : 'neutral'}
                            label={userDetail?.isFriend ? '好友关系中' : '已解除'}
                          />
                        </div>
                        <div className="kv-row">
                          <span className="kv-key">单聊消息数</span>
                          <span className="kv-val">{userDetail?.messageCount ?? selected.messageCount}</span>
                        </div>
                        <div className="kv-row">
                          <span className="kv-key">最近资料同步</span>
                          <span className="kv-val">
                            {userDetail?.syncedAt ? new Date(userDetail.syncedAt).toLocaleString('zh-CN') : '未同步'}
                          </span>
                        </div>
                      </div>
                    </AppCard>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </>
  );
};

export default {
  navPages: {
    '/conversations': ConversationsPage,
  },
};
