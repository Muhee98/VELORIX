import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n.js';
import { post, put } from '../api.js';
import { Icon, Avatar } from '../components/ui.jsx';

const RAIL_LIMIT = 9;

export default function Nav({
  servers,
  activeServerId,
  onSelectServer,
  server,
  me,
  wallet,
  unread,
  friendCount,
  activeChannelId,
  onSelectChannel,
  onRefreshServer,
  onOpenModal,
  onOpenSettings,
  onSignOut,
  sidebarOpen,
  onCloseSidebar,
  notify,
  serverLoading,
}) {
  const { t, lang } = useI18n();
  const L = (key, fallback) => {
    const value = t(key);
    return value === key ? fallback : value;
  };

  const [collapsed, setCollapsed] = useState(() => new Set());
  const [drag, setDrag] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const [creating, setCreating] = useState(null);
  const [draftName, setDraftName] = useState('');
  const [busy, setBusy] = useState(false);
  const dragRef = useRef(null);
  const scrollRef = useRef(null);
  const touchTimer = useRef(null);
  const touchDrag = useRef(null);

  const beginDrag = (payload) => {
    dragRef.current = payload;
    setDrag(payload);
  };
  const endDrag = () => {
    dragRef.current = null;
    setDrag(null);
    setDropTarget(null);
  };

  const channels = useMemo(
    () => [...(server?.channels || [])].sort((a, b) => a.position - b.position),
    [server]
  );
  const categories = useMemo(
    () => [...(server?.categories || [])].sort((a, b) => a.position - b.position),
    [server]
  );

  const visibleChannels = channels.filter((c) => c.canView);
  const uncategorized = visibleChannels.filter((c) => !c.categoryId);
  const canManageChannels = !!server?.me?.isAdmin || !!(server?.me?.canManageChannels);
  const canManageServer = !!server?.me?.isAdmin || !!server?.me?.isOwner;

  const invite = server?.invites?.[0] || null;

  const saveLayout = async (nextCategories, nextChannels) => {
    if (!server) return;
    setBusy(true);
    try {
      await put(`/api/servers/${server.id}/layout`, {
        categories: nextCategories.map((c, index) => ({ id: c.id, position: index })),
        channels: nextChannels.map((c, index) => ({ id: c.id, categoryId: c.categoryId ?? null, position: index })),
      });
      await onRefreshServer();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const moveChannel = async (channel, categoryId, beforeChannel) => {
    const ordered = channels.filter((c) => c.id !== channel.id);
    const moved = { ...channel, categoryId: categoryId ?? null };
    let index = ordered.length;
    if (beforeChannel) {
      const found = ordered.findIndex((c) => c.id === beforeChannel.id);
      if (found >= 0) index = found;
    } else {
      let last = -1;
      ordered.forEach((c, i) => {
        if ((c.categoryId ?? null) === (categoryId ?? null)) last = i;
      });
      index = last >= 0 ? last + 1 : ordered.length;
    }
    ordered.splice(index, 0, moved);
    await saveLayout(categories, ordered);
  };

  const moveCategory = async (category, beforeCategory) => {
    const ordered = categories.filter((c) => c.id !== category.id);
    const found = beforeCategory ? ordered.findIndex((c) => c.id === beforeCategory.id) : -1;
    ordered.splice(found >= 0 ? found : ordered.length, 0, category);
    await saveLayout(ordered, channels);
  };

  const onChannelDrop = async (targetChannel) => {
    const current = dragRef.current;
    endDrag();
    if (!current || !server) return;
    if (current.kind === 'channel') {
      if (current.item.id === targetChannel.id) return;
      await moveChannel(current.item, targetChannel.categoryId ?? null, targetChannel);
    } else if (current.kind === 'category') {
      await moveCategory(current.item, null);
    }
  };

  const onCategoryDrop = async (targetCategory) => {
    const current = dragRef.current;
    endDrag();
    if (!current || !server) return;
    if (current.kind === 'channel') {
      await moveChannel(current.item, targetCategory.id, null);
    } else if (current.kind === 'category') {
      if (current.item.id === targetCategory.id) return;
      await moveCategory(current.item, targetCategory);
    }
  };

  const onUncategorizedDrop = async () => {
    const current = dragRef.current;
    endDrag();
    if (!current || current.kind !== 'channel') return;
    await moveChannel(current.item, null, null);
  };

  const submitCreate = async () => {
    const name = draftName.trim();
    if (!name || !creating || !server) return;
    setBusy(true);
    try {
      if (creating.type === 'category') {
        await post(`/api/servers/${server.id}/categories`, { name });
      } else {
        await post(`/api/servers/${server.id}/channels`, {
          name,
          type: creating.channelType || 'text',
          categoryId: creating.categoryId ?? null,
        });
      }
      setDraftName('');
      setCreating(null);
      await onRefreshServer();
    } catch (err) {
      notify(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const copyInvite = async () => {
    if (!invite) return;
    const url = `${window.location.origin}${invite.path || `/invite/${invite.code}`}`;
    try {
      await navigator.clipboard.writeText(url);
      notify(t('copied'), 'ok');
    } catch {
      notify(url, 'ok');
    }
  };

  const toggleCategory = (id) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const railServers = servers.slice(0, RAIL_LIMIT);

  /* Touch dragging: long-press a channel or category, then release over a target. */
  useEffect(() => {
    const node = scrollRef.current;
    if (!node || !canManageChannels) return undefined;

    const onTouchStart = (event) => {
      if (event.touches.length !== 1) return;
      const row = event.target?.closest?.('[data-drag]');
      if (!row) return;
      const kind = row.dataset.drag;
      const id = Number(row.dataset.id);
      const item = kind === 'channel' ? channels.find((c) => c.id === id) : categories.find((c) => c.id === id);
      if (!item) return;
      clearTimeout(touchTimer.current);
      touchDrag.current = null;
      touchTimer.current = setTimeout(() => {
        touchDrag.current = { kind, item };
        beginDrag({ kind, item });
        setDropTarget(null);
        if (navigator.vibrate) navigator.vibrate(10);
      }, 260);
    };

    const onTouchMove = (event) => {
      if (!touchDrag.current) {
        clearTimeout(touchTimer.current);
        return;
      }
      event.preventDefault();
      const touch = event.touches[0];
      const target = document.elementFromPoint(touch.clientX, touch.clientY)?.closest?.('[data-drop]');
      setDropTarget(target?.dataset.drop || null);
    };

    const finish = async (event) => {
      clearTimeout(touchTimer.current);
      const active = touchDrag.current;
      touchDrag.current = null;
      if (!active) return;
      const touch = event.changedTouches?.[0];
      const target = touch ? document.elementFromPoint(touch.clientX, touch.clientY)?.closest?.('[data-drop]') : null;
      const key = target?.dataset.drop || '';
      setDropTarget(null);
      const [kind, rawId] = key.split(':');
      const id = Number(rawId);
      if (kind === 'channel') {
        const targetChannel = channels.find((c) => c.id === id);
        if (targetChannel) await onChannelDrop(targetChannel);
        else endDrag();
      } else if (kind === 'cat') {
        const targetCategory = categories.find((c) => c.id === id);
        if (targetCategory) await onCategoryDrop(targetCategory);
        else endDrag();
      } else if (kind === 'body') {
        const targetCategory = categories.find((c) => c.id === id);
        const current = dragRef.current;
        endDrag();
        if (targetCategory && current?.kind === 'channel') await moveChannel(current.item, targetCategory.id, null);
      } else if (kind === 'uncat') {
        await onUncategorizedDrop();
      } else {
        endDrag();
      }
    };

    node.addEventListener('touchstart', onTouchStart, { passive: true });
    node.addEventListener('touchmove', onTouchMove, { passive: false });
    node.addEventListener('touchend', finish);
    node.addEventListener('touchcancel', finish);
    return () => {
      clearTimeout(touchTimer.current);
      node.removeEventListener('touchstart', onTouchStart);
      node.removeEventListener('touchmove', onTouchMove);
      node.removeEventListener('touchend', finish);
      node.removeEventListener('touchcancel', finish);
    };
  }, [canManageChannels, channels, categories, onChannelDrop, onCategoryDrop, onUncategorizedDrop, moveChannel, beginDrag, endDrag]);


  const channelRow = (channel) => {
    const active = channel.id === activeChannelId;
    const dropKey = `channel:${channel.id}`;
    return (
      <button
        key={channel.id}
        type="button"
        draggable={canManageChannels}
        data-drag="channel"
        data-id={channel.id}
        data-drop={dropKey}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          beginDrag({ kind: 'channel', item: channel });
        }}
        onDragEnd={endDrag}
        onDragOver={(e) => {
          if (!canManageChannels || !dragRef.current) return;
          e.preventDefault();
          setDropTarget(dropKey);
        }}
        onDragLeave={() => setDropTarget((prev) => (prev === dropKey ? null : prev))}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onChannelDrop(channel);
        }}
        onClick={() => onSelectChannel(channel.id)}
        className={`channel ${active ? 'active' : ''} ${dropTarget === dropKey ? 'drop-target' : ''} ${
          channel.isPrivate ? 'is-private' : ''
        }`}
      >
        <Icon name={channel.type === 'voice' ? 'volume' : channel.isPrivate ? 'lock' : 'hash'} size={16} />
        <span className="channel-name">{channel.name}</span>
        {channel.type === 'voice' && channel.voiceUsers?.length ? (
          <span className="pill gold">{channel.voiceUsers.length}</span>
        ) : null}
      </button>
    );
  };

  return (
    <>
      <div className="rail">
        <div className="rail-brand" title="VELORIX">
          V
        </div>
        <div className="rail-divider" />
        {railServers.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`rail-server ${s.id === activeServerId ? 'active' : ''}`}
            onClick={() => onSelectServer(s.id)}
            title={s.name}
          >
            {s.iconUrl ? <img src={s.iconUrl} alt={s.name} /> : <span>{s.name.slice(0, 2).toUpperCase()}</span>}
            {s.boostLevel > 0 ? <i className="rail-boost" /> : null}
          </button>
        ))}
        <button type="button" className="rail-add" onClick={() => onOpenModal('createServer')} title={t('createServer')}>
          <Icon name="plus" size={18} />
        </button>
        <button type="button" className="rail-add" onClick={() => onOpenModal('join')} title={t('joinServer')}>
          <Icon name="link" size={18} />
        </button>
        <div className="rail-spacer" />
        <button type="button" className="rail-icon" onClick={() => onOpenModal('dms')} title={L('dms', 'Direct messages')}>
          <Icon name="send" size={18} />
        </button>
        <button type="button" className="rail-icon" onClick={() => onOpenModal('discover')} title={L('discover', 'Discover')}>
          <Icon name="globe" size={18} />
        </button>
        <button type="button" className="rail-icon" onClick={() => onOpenModal('shop')} title={L('shop', 'Shop')}>
          <Icon name="star" size={18} />
        </button>
        <button type="button" className="rail-icon" onClick={() => onOpenModal('wallet')} title={t('wallet')}>
          <Icon name="coin" size={18} />
          <span className="rail-badge gold">{wallet?.balance ?? 0}</span>
        </button>
        <button type="button" className="rail-icon" onClick={() => onOpenModal('friends')} title={t('friends')}>
          <Icon name="users" size={18} />
          {friendCount ? <span className="rail-badge">{friendCount}</span> : null}
        </button>
        <button type="button" className="rail-icon" onClick={() => onOpenModal('notifications')} title={t('notifications')}>
          <Icon name="bell" size={18} />
          {unread ? <span className="rail-badge danger">{unread}</span> : null}
        </button>
        <button type="button" className="rail-avatar" onClick={() => onOpenModal('profile')} title={t('profile')}>
          <Avatar user={me} size={34} />
        </button>
      </div>

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-head">
          <div className="server-title">
            <div className="server-icon">
              {server?.server?.iconUrl ? (
                <img src={server.server.iconUrl} alt={server.server.name} />
              ) : (
                <span>{(server?.server?.name || 'V').slice(0, 1).toUpperCase()}</span>
              )}
            </div>
            <div className="server-meta">
              <strong>{server?.server?.name || t('servers')}</strong>
              <span>
                {server ? `${server.members.length} ${t('members')}` : t('noServers')}
                {server?.server?.boostLevel ? ` · ${t('level')} ${server.server.boostLevel}` : ''}
              </span>
            </div>
            <button type="button" className="icon-btn" onClick={onCloseSidebar} title={t('close')}>
              <Icon name="x" size={16} />
            </button>
          </div>
          {server ? (
            <div className="sidebar-actions">
              <button
                type="button"
                className="btn gold sm"
                onClick={() => (onOpenSettings ? onOpenSettings('boosts') : onOpenModal('settings'))}
                title={L('boostServer', 'Boost this server')}
              >
                <Icon name="star" size={14} />
                {L('boost', 'Boost')}
              </button>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => (onOpenSettings ? onOpenSettings('roles') : onOpenModal('settings'))}
                title={L('roles', 'Roles')}
              >
                <Icon name="shield" size={14} />
                {L('roles', 'Roles')}
              </button>
              {canManageServer ? (
                <button type="button" className="btn ghost sm" onClick={copyInvite}>
                  <Icon name="link" size={14} />
                  {t('inviteLink')}
                </button>
              ) : null}
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => (onOpenSettings ? onOpenSettings('general') : onOpenModal('settings'))}
              >
                <Icon name="settings" size={14} />
                {t('settings')}
              </button>
            </div>
          ) : null}
        </div>

        <div className="channel-scroll" ref={scrollRef}>
          {!server ? (
            <div className="sidebar-empty">
              <p>{t('noServers')}</p>
              <button type="button" className="btn gold sm" onClick={() => onOpenModal('createServer')}>
                <Icon name="plus" size={14} />
                {t('createServer')}
              </button>
              <button type="button" className="btn ghost sm" onClick={() => onOpenModal('join')}>
                {t('joinServer')}
              </button>
            </div>
          ) : null}

          {server && !visibleChannels.length ? <p className="hint pad">{t('noTextChannels')}</p> : null}

          {uncategorized.length ? (
            <div
              className={`channel-group ${dropTarget === 'uncat' ? 'drop-target' : ''}`}
              data-drop="uncat"
              onDragOver={(e) => {
                if (!canManageChannels || !dragRef.current) return;
                e.preventDefault();
                setDropTarget('uncat');
              }}
              onDrop={(e) => {
                e.preventDefault();
                onUncategorizedDrop();
              }}
            >
              {uncategorized.map(channelRow)}
            </div>
          ) : null}

          {categories.map((category) => {
            const items = visibleChannels.filter((c) => c.categoryId === category.id);
            const isCollapsed = collapsed.has(category.id);
            const dropKey = `cat:${category.id}`;
            return (
              <section key={category.id} className="channel-group">
                <div
                  className={`category-head ${dropTarget === dropKey ? 'drop-target' : ''}`}
                  data-drag="category"
                  data-id={category.id}
                  data-drop={dropKey}
                  draggable={canManageChannels}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move';
                    beginDrag({ kind: 'category', item: category });
                  }}
                  onDragEnd={endDrag}
                  onDragOver={(e) => {
                    if (!canManageChannels || !dragRef.current) return;
                    e.preventDefault();
                    setDropTarget(dropKey);
                  }}
                  onDragLeave={() => setDropTarget((prev) => (prev === dropKey ? null : prev))}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onCategoryDrop(category);
                  }}
                  onClick={() => toggleCategory(category.id)}
                >
                  <Icon name={isCollapsed ? 'chevron' : 'chevronDown'} size={14} />
                  <span>{category.name}</span>
                  {canManageChannels ? (
                    <button
                      type="button"
                      className="icon-btn tiny"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCreating({ type: 'channel', categoryId: category.id, channelType: 'text' });
                        setDraftName('');
                      }}
                      title={t('newChannel')}
                    >
                      <Icon name="plus" size={12} />
                    </button>
                  ) : null}
                </div>
                {!isCollapsed ? (
                  <div
                    className={`channel-group ${dropTarget === `body:${category.id}` ? 'drop-target' : ''}`}
                    data-drop={`body:${category.id}`}
                    onDragOver={(e) => {
                      if (!canManageChannels || !dragRef.current) return;
                      e.preventDefault();
                      setDropTarget(`body:${category.id}`);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const current = dragRef.current;
                      endDrag();
                      if (!current) return;
                      if (current.kind === 'channel') moveChannel(current.item, category.id, null);
                    }}
                  >
                    {items.map(channelRow)}
                    {!items.length ? <p className="hint pad-sm">{t('emptyState')}</p> : null}
                  </div>
                ) : null}
              </section>
            );
          })}

          {creating ? (
            <div className="create-inline">
              <input
                autoFocus
                className="input sm"
                placeholder={creating.type === 'category' ? t('categoryName') : t('channelName')}
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitCreate();
                  if (e.key === 'Escape') setCreating(null);
                }}
              />
              <button type="button" className="btn gold sm" disabled={busy} onClick={submitCreate}>
                {t('create')}
              </button>
            </div>
          ) : null}
        </div>

        {server && canManageChannels ? (
          <div className="sidebar-foot">
            <button
              type="button"
              className="btn ghost sm full"
              onClick={() => {
                setCreating({ type: 'category' });
                setDraftName('');
              }}
            >
              <Icon name="plus" size={14} />
              {t('newCategory')}
            </button>
            <button
              type="button"
              className="btn ghost sm full"
              onClick={() => {
                setCreating({ type: 'channel', categoryId: categories[0]?.id ?? null, channelType: 'text' });
                setDraftName('');
              }}
            >
              <Icon name="plus" size={14} />
              {t('newChannel')}
            </button>
          </div>
        ) : null}

        <div className="user-bar">
          <button type="button" className="user-bar-main" onClick={() => onOpenModal('profile')}>
            <Avatar user={me} size={34} />
            <div className="user-bar-text">
              <strong>{me?.displayName || me?.username}</strong>
              <span className="gold-text">
                <Icon name="coin" size={12} /> {wallet?.balance ?? 0} V
              </span>
            </div>
          </button>
          <button type="button" className="icon-btn" onClick={() => onOpenModal('account')} title={L('accountSettings', 'Account settings')}>
            <Icon name="settings" size={16} />
          </button>
          <button type="button" className="icon-btn" onClick={() => onOpenModal('wallet')} title={t('wallet')}>
            <Icon name="coin" size={16} />
          </button>
          <button type="button" className="icon-btn" onClick={onSignOut} title={t('signOut')}>
            <Icon name="logout" size={16} />
          </button>
        </div>
        {serverLoading ? <div className="loading-line" /> : null}
        {busy ? <div className="loading-line" /> : null}
        <span className="sr-only">{lang}</span>
      </aside>
    </>
  );
}
