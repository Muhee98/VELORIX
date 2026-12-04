import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n.js';
import { get, post, patch, put, del, uploadFile } from '../api.js';
import { Icon, Avatar, Spinner, timeAgo, clockTime } from '../components/ui.jsx';

const QUICK_EMOJI = ['👍', '🔥', '💛', '😂', '😮', '🎉'];

export default function Chat({
  server,
  channel,
  me,
  liveEvent,
  onRefreshServer,
  onOpenSidebar,
  onOpenMembers,
  onOpenSettings,
  onOpenModal,
  notify,
}) {
  const { t } = useI18n();
  const L = (key, fallback) => {
    const value = t(key);
    return value === key ? fallback : value;
  };

  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState(null);
  const [editDraft, setEditDraft] = useState('');
  const [pickerFor, setPickerFor] = useState(null);
  const [voiceUsers, setVoiceUsers] = useState([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [attach, setAttach] = useState(null);
  const [uploading, setUploading] = useState(false);
  const scrollRef = useRef(null);
  const fileRef = useRef(null);

  const channelId = channel?.id ?? null;

  const scrollToBottom = useCallback((smooth = false) => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const loadMessages = useCallback(async () => {
    if (!channelId || channel?.type === 'voice') {
      setMessages([]);
      return;
    }
    setLoading(true);
    try {
      const data = await get(`/api/channels/${channelId}/messages?limit=60`);
      setMessages(data.messages || []);
      requestAnimationFrame(() => scrollToBottom(false));
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setLoading(false);
    }
  }, [channelId, channel?.type, notify, scrollToBottom]);

  const loadVoice = useCallback(async () => {
    if (!channelId || channel?.type !== 'voice') {
      setVoiceUsers([]);
      return;
    }
    try {
      const data = await get(`/api/channels/${channelId}/voice`);
      setVoiceUsers(data.users || []);
    } catch {
      setVoiceUsers([]);
    }
  }, [channelId, channel?.type]);

  useEffect(() => {
    setSearch('');
    setSearchOpen(false);
    setEditing(null);
    setAttach(null);
    loadMessages();
    loadVoice();
  }, [channelId, loadMessages, loadVoice]);

  useEffect(() => {
    if (!liveEvent) return;
    const { t: type } = liveEvent;
    if (type === 'message_create' && liveEvent.channelId === channelId && liveEvent.message) {
      setMessages((prev) => {
        if (prev.some((m) => m.id === liveEvent.message.id)) return prev;
        return [...prev, liveEvent.message];
      });
      requestAnimationFrame(() => scrollToBottom(true));
      return;
    }
    if (type === 'message_update' && liveEvent.channelId === channelId && liveEvent.message) {
      setMessages((prev) => prev.map((m) => (m.id === liveEvent.message.id ? liveEvent.message : m)));
      return;
    }
    if (type === 'message_delete' && liveEvent.channelId === channelId) {
      setMessages((prev) => prev.filter((m) => m.id !== liveEvent.messageId));
      return;
    }
    if (type === 'voice') {
      loadVoice();
      onRefreshServer();
    }
  }, [liveEvent, channelId, loadVoice, onRefreshServer, scrollToBottom]);

  const memberFor = useCallback(
    (userId) => (server?.members || []).find((m) => m.id === userId) || null,
    [server]
  );

  const roleColor = useCallback(
    (userId) => {
      const member = memberFor(userId);
      if (!member || !member.roleIds?.length) return null;
      const roles = (server?.roles || []).filter((r) => member.roleIds.includes(r.id));
      if (!roles.length) return null;
      roles.sort((a, b) => b.position - a.position);
      return roles[0]?.color || null;
    },
    [memberFor, server]
  );

  const send = async () => {
    const content = draft.trim();
    if ((!content && !attach) || sending || !channelId) return;
    setSending(true);
    try {
      let attachmentFileId = null;
      if (attach) {
        setUploading(true);
        const uploaded = await uploadFile(attach, { channelId, scope: 'channel' });
        attachmentFileId = uploaded?.file?.id ?? uploaded?.id ?? null;
        setUploading(false);
      }
      const data = await post(`/api/channels/${channelId}/messages`, {
        content,
        attachmentFileId,
      });
      const message = data.message;
      if (message) {
        setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
      }
      setDraft('');
      setAttach(null);
      if (fileRef.current) fileRef.current.value = '';
      requestAnimationFrame(() => scrollToBottom(true));
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setSending(false);
      setUploading(false);
    }
  };

  const saveEdit = async (messageId) => {
    const content = editDraft.trim();
    if (!content) return;
    try {
      const data = await patch(`/api/channels/${channelId}/messages/${messageId}`, { content });
      const message = data.message;
      setMessages((prev) => prev.map((m) => (m.id === messageId ? message ?? { ...m, content } : m)));
      setEditing(null);
      setEditDraft('');
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const removeMessage = async (messageId) => {
    try {
      await del(`/api/channels/${channelId}/messages/${messageId}`);
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const toggleReaction = async (messageId, emoji) => {
    try {
      const data = await put(`/api/channels/${channelId}/messages/${messageId}/reactions`, { emoji });
      if (data.message) {
        setMessages((prev) => prev.map((m) => (m.id === messageId ? data.message : m)));
      }
      setPickerFor(null);
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const joinVoice = async () => {
    try {
      const data = await post(`/api/channels/${channelId}/voice/join`);
      setVoiceUsers(data.users || []);
      onRefreshServer();
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const leaveVoice = async () => {
    try {
      const data = await post(`/api/channels/${channelId}/voice/leave`);
      setVoiceUsers(data.users || []);
      onRefreshServer();
    } catch (err) {
      notify(err.message, 'err');
    }
  };

  const filtered = useMemo(() => {
    if (!search.trim()) return messages;
    const term = search.trim().toLowerCase();
    return messages.filter(
      (m) => m.content?.toLowerCase().includes(term) || m.author?.username?.toLowerCase().includes(term)
    );
  }, [messages, search]);

  const inVoice = voiceUsers.some((u) => u.id === me?.id);
  const canManageMessages = !!server?.me?.isAdmin || !!server?.me?.canManageMessages;

  if (!server) {
    return (
      <main className="main">
        <div className="topbar">
          <button type="button" className="icon-btn mobile-only" onClick={onOpenSidebar}>
            <Icon name="menu" size={18} />
          </button>
          <div className="topbar-title">
            <strong>VELORIX</strong>
          </div>
        </div>
        <div className="welcome">
          <div className="brand-mark" style={{ width: 76, height: 76, borderRadius: 24, fontSize: 34 }}>
            V
          </div>
          <h1>{L('welcomeTitle', 'Welcome to VELORIX')}</h1>
          <p>{L('welcomeSub', 'Create your first premium server, or join one with an invite link.')}</p>
          <div className="row center gap">
            <button type="button" className="btn gold" onClick={() => onOpenModal('createServer')}>
              <Icon name="plus" size={16} />
              {t('createServer')}
            </button>
            <button type="button" className="btn ghost" onClick={() => onOpenModal('join')}>
              <Icon name="link" size={16} />
              {t('joinServer')}
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (!channel) {
    return (
      <main className="main">
        <div className="topbar">
          <button type="button" className="icon-btn mobile-only" onClick={onOpenSidebar}>
            <Icon name="menu" size={18} />
          </button>
          <div className="topbar-title">
            <strong>{server.server.name}</strong>
            <span>{t('noChannelSelected')}</span>
          </div>
        </div>
        <div className="welcome">
          <h1>{t('noChannelSelected')}</h1>
          <p>{t('selectChannel')}</p>
        </div>
      </main>
    );
  }

  return (
    <main className="main">
      <div className="topbar">
        <button type="button" className="icon-btn mobile-only" onClick={onOpenSidebar}>
          <Icon name="menu" size={18} />
        </button>
        <div className="topbar-title">
          <strong>
            <Icon name={channel.type === 'voice' ? 'volume' : channel.isPrivate ? 'lock' : 'hash'} size={16} />
            {channel.name}
          </strong>
          {channel.topic ? <span>{channel.topic}</span> : null}
        </div>
        <div className="topbar-actions">
          {channel.type === 'text' ? (
            <button
              type="button"
              className={`icon-btn ${searchOpen ? 'active' : ''}`}
              onClick={() => setSearchOpen((v) => !v)}
              title={t('searchMessages')}
            >
              <Icon name="search" size={17} />
            </button>
          ) : null}
          <button type="button" className="icon-btn mobile-only" onClick={onOpenMembers} title={t('members')}>
            <Icon name="users" size={17} />
          </button>
          <button type="button" className="icon-btn" onClick={onOpenSettings} title={t('settings')}>
            <Icon name="settings" size={17} />
          </button>
        </div>
      </div>

      {searchOpen ? (
        <div className="search-bar">
          <Icon name="search" size={15} />
          <input
            autoFocus
            className="input bare"
            placeholder={t('searchPlaceholder')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <span className="hint">{filtered.length}</span>
          <button type="button" className="icon-btn" onClick={() => { setSearch(''); setSearchOpen(false); }}>
            <Icon name="x" size={15} />
          </button>
        </div>
      ) : null}

      {channel.type === 'voice' ? (
        <div className="voice-stage">
          <div className="voice-card">
            <div className="voice-icon">
              <Icon name="volume" size={26} />
            </div>
            <h2>{channel.name}</h2>
            <p className="hint">{L('voiceRoom', 'Voice room presence — who is connected right now.')}</p>
            <div className="voice-users">
              {voiceUsers.length ? (
                voiceUsers.map((u) => (
                  <div key={u.id} className="voice-user">
                    <Avatar user={u} size={38} />
                    <span>{u.displayName || u.username}</span>
                    <span className="pill ok">{t('inVoice')}</span>
                  </div>
                ))
              ) : (
                <p className="hint">{t('noOneInVoice')}</p>
              )}
            </div>
            <div className="row gap">
              {inVoice ? (
                <button type="button" className="btn danger" onClick={leaveVoice}>
                  {t('leaveVoice')}
                </button>
              ) : (
                <button type="button" className="btn gold" onClick={joinVoice} disabled={!channel.canConnect}>
                  {t('joinVoice')}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="messages" ref={scrollRef}>
            {loading ? (
              <div className="center-pad">
                <Spinner />
              </div>
            ) : null}
            {!loading && !filtered.length ? (
              <div className="messages-empty">
                <h2>
                  <Icon name="hash" size={18} /> {channel.name}
                </h2>
                <p>{L('channelStart', 'This is the start of the channel. Say something golden.')}</p>
              </div>
            ) : null}

            {filtered.map((message, index) => {
              const prev = filtered[index - 1];
              const grouped =
                prev &&
                prev.author?.id === message.author?.id &&
                Math.abs(message.createdAt - prev.createdAt) < 5 * 60 * 1000 &&
                !message.attachment;
              const mine = message.author?.id === me?.id;
              const color = roleColor(message.author?.id);
              const member = memberFor(message.author?.id);
              return (
                <article key={message.id} className={`message ${grouped ? 'grouped' : ''}`}>
                  {!grouped ? (
                    <Avatar user={message.author} size={40} />
                  ) : (
                    <span className="message-time-inline">{clockTime(message.createdAt)}</span>
                  )}
                  <div className="message-body">
                    {!grouped ? (
                      <header className="message-head">
                        <strong style={color ? { color } : undefined}>
                          {message.author?.displayName || message.author?.username}
                        </strong>
                        {member?.isBot ? <span className="pill gold">{L('bot', 'BOT')}</span> : null}
                        {server.server.ownerId === message.author?.id ? (
                          <span className="pill">{t('owner')}</span>
                        ) : null}
                        <span className="hint">{clockTime(message.createdAt)}</span>
                      </header>
                    ) : null}

                    {editing === message.id ? (
                      <div className="edit-row">
                        <input
                          className="input sm"
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') saveEdit(message.id);
                            if (e.key === 'Escape') setEditing(null);
                          }}
                        />
                        <button type="button" className="btn gold sm" onClick={() => saveEdit(message.id)}>
                          {t('save')}
                        </button>
                        <button type="button" className="btn ghost sm" onClick={() => setEditing(null)}>
                          {t('cancel')}
                        </button>
                      </div>
                    ) : (
                      message.content && <p className="message-text">{message.content}</p>
                    )}

                    {message.attachment ? (
                      <a
                        className="attachment"
                        href={message.attachment.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {String(message.attachment.mime || '').startsWith('image/') ? (
                          <img src={message.attachment.url} alt={message.attachment.name} />
                        ) : (
                          <span className="file-chip">
                            <Icon name="file" size={16} />
                            {message.attachment.name}
                          </span>
                        )}
                      </a>
                    ) : null}

                    {message.editedAt ? <span className="hint">{t('edited')}</span> : null}

                    {message.reactions?.length ? (
                      <div className="reactions">
                        {message.reactions.map((reaction) => (
                          <button
                            key={reaction.emoji}
                            type="button"
                            className={`reaction ${reaction.me ? 'mine' : ''}`}
                            onClick={() => toggleReaction(message.id, reaction.emoji)}
                          >
                            <span>{reaction.emoji}</span>
                            <b>{reaction.count}</b>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  {channel.canSend ? (
                    <div className="message-actions">
                      <button
                        type="button"
                        className="icon-btn tiny"
                        title={t('addReaction')}
                        onClick={() => setPickerFor(pickerFor === message.id ? null : message.id)}
                      >
                        <Icon name="smile" size={14} />
                      </button>
                      {mine ? (
                        <button
                          type="button"
                          className="icon-btn tiny"
                          title={t('editMessage')}
                          onClick={() => {
                            setEditing(message.id);
                            setEditDraft(message.content || '');
                          }}
                        >
                          <Icon name="edit" size={14} />
                        </button>
                      ) : null}
                      {mine || canManageMessages ? (
                        <button
                          type="button"
                          className="icon-btn tiny danger"
                          title={t('deleteMessage')}
                          onClick={() => removeMessage(message.id)}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      ) : null}
                      {pickerFor === message.id ? (
                        <div className="emoji-pop">
                          {QUICK_EMOJI.map((emoji) => (
                            <button key={emoji} type="button" onClick={() => toggleReaction(message.id, emoji)}>
                              {emoji}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>

          <div className="composer">
            {attach ? (
              <div className="attach-chip">
                <Icon name="file" size={14} />
                <span>{attach.name}</span>
                <button
                  type="button"
                  className="icon-btn tiny"
                  onClick={() => {
                    setAttach(null);
                    if (fileRef.current) fileRef.current.value = '';
                  }}
                >
                  <Icon name="x" size={12} />
                </button>
              </div>
            ) : null}
            <div className="composer-row">
              <button
                type="button"
                className="icon-btn"
                onClick={() => fileRef.current?.click()}
                title={t('attachImage')}
                disabled={!channel.canSend}
              >
                <Icon name="plus" size={18} />
              </button>
              <input
                ref={fileRef}
                type="file"
                hidden
                accept="image/*,application/pdf,text/plain"
                onChange={(e) => setAttach(e.target.files?.[0] || null)}
              />
              <textarea
                className="composer-input"
                rows={1}
                placeholder={channel.canSend ? t('messagePlaceholder') : t('permissionDenied')}
                value={draft}
                disabled={!channel.canSend}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <button type="button" className="btn gold sm" onClick={send} disabled={sending || !channel.canSend}>
                {sending || uploading ? <Spinner /> : <Icon name="send" size={16} />}
                {t('send')}
              </button>
            </div>
            <div className="composer-emoji">
              {QUICK_EMOJI.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className="emoji-btn"
                  disabled={!channel.canSend}
                  onClick={() => setDraft((prev) => `${prev}${emoji}`)}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      <span className="sr-only">{timeAgo(Date.now())}</span>
    </main>
  );
}
