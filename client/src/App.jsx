import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from './i18n.js';
import { get, post, setToken, openSocket, ApiError } from './api.js';
import AuthView from './views/AuthView.jsx';
import Nav from './views/Nav.jsx';
import Chat from './views/Chat.jsx';
import MemberList from './views/MemberList.jsx';
import ServerSettings from './views/ServerSettings.jsx';
import {
  WalletPanel,
  FriendsPanel,
  NotificationsPanel,
  ProfilePanel,
  CreateServerModal,
  JoinServerModal,
  InviteLanding,
  UserCardModal,
} from './views/Panels.jsx';
import { DmPanel, DiscoverPanel, ShopPanel, ProfileSettingsPanel, PublicProfilePanel } from './views/SocialPanels.jsx';
import { Toast, Spinner } from './components/ui.jsx';

function readInviteFromPath() {
  const match = window.location.pathname.match(/^\/invite\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : '';
}

export default function App() {
  const { t } = useI18n();
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState(null);
  const [meta, setMeta] = useState(null);
  const [serverId, setServerId] = useState(null);
  const [server, setServer] = useState(null);
  const [channelId, setChannelId] = useState(null);
  const [serverLoading, setServerLoading] = useState(false);
  const [modal, setModal] = useState(null);
  const [settingsTab, setSettingsTab] = useState('general');
  const openSettings = (tab = 'general') => {
    setSettingsTab(tab);
    setModal('settings');
  };
  const [toast, setToast] = useState(null);
  const [liveEvent, setLiveEvent] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [inviteCode, setInviteCode] = useState(readInviteFromPath);
  const [userCard, setUserCard] = useState(null);
  const [dmId, setDmId] = useState(null);
  const [profileUserId, setProfileUserId] = useState(null);

  const serverIdRef = useRef(null);
  const toastTimer = useRef(null);
  const refreshTimer = useRef(null);

  serverIdRef.current = serverId;

  const notify = useCallback((message, kind = 'ok') => {
    if (!message) return;
    setToast({ message, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3800);
  }, []);

  const refreshSession = useCallback(async () => {
    const data = await get('/api/me');
    setSession(data);
    return data;
  }, []);

  const loadServer = useCallback(
    async (id, { silent = false } = {}) => {
      if (!id) {
        setServer(null);
        setServerId(null);
        return null;
      }
      if (!silent) setServerLoading(true);
      try {
        const data = await get(`/api/servers/${id}`);
        setServer(data);
        setServerId(id);
        const visible = (data.channels || []).filter((c) => c.type === 'text' && c.canView);
        setChannelId((prev) => (visible.some((c) => c.id === prev) ? prev : visible[0]?.id ?? null));
        return data;
      } catch (err) {
        if (!silent) notify(err.message, 'err');
        return null;
      } finally {
        if (!silent) setServerLoading(false);
      }
    },
    [notify]
  );

  const scheduleRefresh = useCallback(
    (id) => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => {
        loadServer(id, { silent: true });
      }, 220);
    },
    [loadServer]
  );

  /* ------------------------------ boot session ----------------------------- */
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [me, metaData] = await Promise.all([get('/api/me'), get('/api/meta').catch(() => null)]);
        if (!alive) return;
        setSession(me);
        if (metaData) setMeta(metaData);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) setToken('');
      } finally {
        if (alive) setBooting(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  /* --------------------------- first server select -------------------------- */
  useEffect(() => {
    if (!session) return;
    if (!serverId && session.servers?.length) loadServer(session.servers[0].id);
  }, [session, serverId, loadServer]);

  /* -------------------------------- realtime -------------------------------- */
  useEffect(() => {
    if (!session) return undefined;
    const socket = openSocket((event) => {
      if (!event || !event.t) return;
      if (event.t === 'message_create' || event.t === 'message_update' || event.t === 'message_delete') {
        setLiveEvent({ ...event, nonce: Math.random() });
        return;
      }
      if (event.t === 'server_deleted') {
        refreshSession().catch(() => {});
        const target = event.serverId ?? event.id;
        if (target === serverIdRef.current) {
          setServer(null);
          setServerId(null);
          setChannelId(null);
        }
        return;
      }
      if (event.t === 'ready') {
        setLiveEvent({ ...event, nonce: Math.random() });
        return;
      }
      if (
        event.t === 'member_update' ||
        event.t === 'role_update' ||
        event.t === 'channel_update' ||
        event.t === 'server_update' ||
        event.t === 'invite_update' ||
        event.t === 'voice'
      ) {
        if (serverIdRef.current) scheduleRefresh(serverIdRef.current);
      }
    });
    return () => socket.close();
  }, [session, refreshSession, scheduleRefresh]);

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);

  const onAuthed = useCallback(async () => {
    setBooting(true);
    try {
      await refreshSession();
      const metaData = await get('/api/meta').catch(() => null);
      if (metaData) setMeta(metaData);
    } finally {
      setBooting(false);
    }
  }, [refreshSession]);

  const signOut = useCallback(async () => {
    try {
      await post('/api/auth/logout');
    } catch {
      /* ignore */
    }
    setToken('');
    setSession(null);
    setServer(null);
    setServerId(null);
    setChannelId(null);
    setModal(null);
  }, []);

  const handleServerJoined = useCallback(
    async (id) => {
      await refreshSession().catch(() => {});
      if (id) await loadServer(id);
    },
    [refreshSession, loadServer]
  );

  const closeInvite = useCallback(() => {
    setInviteCode('');
    window.history.replaceState(null, '', '/');
  }, []);

  if (booting) {
    return (
      <div className="boot">
        <div className="brand-mark" style={{ width: 60, height: 60, borderRadius: 20, fontSize: 28 }}>
          V
        </div>
        <div className="row" style={{ gap: 10 }}>
          <Spinner />
          <span>{t('loading')}</span>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <>
        <AuthView onAuthed={onAuthed} inviteCode={inviteCode} />
        <Toast toast={toast} />
      </>
    );
  }

  if (inviteCode) {
    return (
      <>
        <InviteLanding
          code={inviteCode}
          onJoined={async (id) => {
            closeInvite();
            await handleServerJoined(id);
            notify(t('joinThisServer'), 'ok');
          }}
          onCancel={() => {
            closeInvite();
            refreshSession().catch(() => {});
          }}
        />
        <Toast toast={toast} />
      </>
    );
  }

  const serverList = session.servers || [];
  const activeChannel = server?.channels?.find((c) => c.id === channelId) || null;

  return (
    <>
      <div className="app">
        <Nav
          servers={serverList}
          activeServerId={serverId}
          onSelectServer={(id) => {
            setSidebarOpen(false);
            loadServer(id);
          }}
          server={server}
          me={session.user}
          wallet={session.wallet}
          unread={session.unreadNotifications || 0}
          friendCount={session.friendsCount || 0}
          activeChannelId={channelId}
          onSelectChannel={(id) => {
            setChannelId(id);
            setSidebarOpen(false);
          }}
          onRefreshServer={() => (serverId ? loadServer(serverId, { silent: true }) : null)}
          onOpenModal={setModal}
          onOpenSettings={openSettings}
          onSignOut={signOut}
          sidebarOpen={sidebarOpen}
          onCloseSidebar={() => setSidebarOpen(false)}
          notify={notify}
          serverLoading={serverLoading}
        />

        <Chat
          server={server}
          channel={activeChannel}
          me={session.user}
          liveEvent={liveEvent}
          onRefreshServer={() => (serverId ? loadServer(serverId, { silent: true }) : null)}
          onOpenSidebar={() => setSidebarOpen(true)}
          onOpenMembers={() => setMembersOpen(true)}
          onOpenSettings={() => openSettings('general')}
          onOpenModal={setModal}
          notify={notify}
        />

        <MemberList
          server={server}
          me={session.user}
          open={membersOpen}
          onClose={() => setMembersOpen(false)}
          onOpenUser={(member) => setUserCard(member)}
        />
      </div>

      {modal === 'settings' && server ? (
        <ServerSettings
          server={server}
          meta={meta}
          me={session.user}
          initialTab={settingsTab}
          onClose={() => setModal(null)}
          onRefresh={() => loadServer(serverId, { silent: true })}
          onServerGone={async () => {
            setModal(null);
            setServer(null);
            setServerId(null);
            setChannelId(null);
            await refreshSession().catch(() => {});
          }}
          notify={notify}
        />
      ) : null}

      {modal === 'profile' ? (
        <ProfilePanel
          me={session.user}
          onClose={() => setModal(null)}
          onSaved={async () => {
            await refreshSession().catch(() => {});
            if (serverId) loadServer(serverId, { silent: true });
            notify(t('saved'), 'ok');
          }}
          notify={notify}
        />
      ) : null}

      {modal === 'wallet' ? (
        <WalletPanel
          onClose={() => setModal(null)}
          onChanged={() => refreshSession().catch(() => {})}
          notify={notify}
        />
      ) : null}

      {modal === 'friends' ? <FriendsPanel onClose={() => setModal(null)} notify={notify} onChanged={() => refreshSession().catch(() => {})} /> : null}

      {modal === 'dms' ? (
        <DmPanel
          me={session.user}
          initialDmId={dmId}
          onClose={() => {
            setModal(null);
            setDmId(null);
          }}
          notify={notify}
          onOpenProfile={(id) => setProfileUserId(id)}
        />
      ) : null}

      {modal === 'discover' ? (
        <DiscoverPanel
          onClose={() => setModal(null)}
          notify={notify}
          onJoined={async () => {
            await refreshSession().catch(() => {});
          }}
        />
      ) : null}

      {modal === 'shop' ? (
        <ShopPanel
          onClose={() => setModal(null)}
          notify={notify}
          onChanged={() => refreshSession().catch(() => {})}
        />
      ) : null}

      {modal === 'account' ? (
        <ProfileSettingsPanel
          me={session.user}
          onClose={() => setModal(null)}
          notify={notify}
          onSaved={async () => {
            await refreshSession().catch(() => {});
            if (serverId) loadServer(serverId, { silent: true });
          }}
        />
      ) : null}

      {profileUserId ? (
        <PublicProfilePanel
          userId={profileUserId}
          me={session.user}
          onClose={() => setProfileUserId(null)}
          notify={notify}
          onOpenDm={(id) => {
            setProfileUserId(null);
            setDmId(id);
            setModal('dms');
          }}
        />
      ) : null}

      {modal === 'notifications' ? (
        <NotificationsPanel
          onClose={() => setModal(null)}
          notify={notify}
          onChanged={() => refreshSession().catch(() => {})}
          onOpenServer={(id) => {
            setModal(null);
            loadServer(id);
          }}
        />
      ) : null}

      {modal === 'createServer' ? (
        <CreateServerModal
          onClose={() => setModal(null)}
          notify={notify}
          onCreated={async (id) => {
            setModal(null);
            await handleServerJoined(id);
          }}
        />
      ) : null}

      {modal === 'join' ? (
        <JoinServerModal
          onClose={() => setModal(null)}
          notify={notify}
          onJoined={async (id) => {
            setModal(null);
            await handleServerJoined(id);
          }}
        />
      ) : null}

      {userCard ? (
        <UserCardModal
          member={userCard}
          server={server}
          me={session.user}
          onClose={() => setUserCard(null)}
          onRefresh={() => (serverId ? loadServer(serverId, { silent: true }) : null)}
          notify={notify}
          onFriendRequest={async () => {
            try {
              await post('/api/friends/requests', { username: userCard.username });
              notify(t('addFriend'), 'ok');
            } catch (err) {
              notify(err.message, 'err');
            }
          }}
        />
      ) : null}

      <Toast toast={toast} />
    </>
  );
}
