import { useMemo } from 'react';
import { useI18n } from '../i18n.js';
import { Icon, Avatar } from '../components/ui.jsx';

export default function MemberList({ server, me, open, onClose, onOpenUser }) {
  const { t } = useI18n();
  const L = (key, fallback) => {
    const value = t(key);
    return value === key ? fallback : value;
  };

  const groups = useMemo(() => {
    if (!server) return [];
    const roles = [...(server.roles || [])].sort((a, b) => b.position - a.position);
    const members = server.members || [];
    const buckets = new Map();
    const roleById = new Map(roles.map((r) => [r.id, r]));

    for (const member of members) {
      let label = L('members', 'Members');
      let color = null;
      let position = -1;
      for (const role of roles) {
        if ((member.roleIds || []).includes(role.id)) {
          label = role.name;
          color = role.color || null;
          position = role.position;
          break;
        }
      }
      if (member.id === server.server?.ownerId) {
        label = t('owner');
        color = '#f6d67a';
        position = 9999;
      }
      const key = `${label}:${position}`;
      if (!buckets.has(key)) buckets.set(key, { label, color, position, members: [] });
      buckets.get(key).members.push({ ...member, roleById });
    }

    return [...buckets.values()]
      .sort((a, b) => b.position - a.position)
      .map((group) => ({
        ...group,
        members: group.members.sort((a, b) => (a.displayName || a.username).localeCompare(b.displayName || b.username)),
      }));
  }, [server, t]);

  if (!server) return null;

  return (
    <aside className={`members ${open ? 'open' : ''}`}>
      <div className="members-head">
        <strong>
          {t('members')} — {server.members.length}
        </strong>
        <button type="button" className="icon-btn mobile-only" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="members-scroll">
        {groups.map((group) => (
          <section key={`${group.label}-${group.position}`} className="member-group">
            <h4 style={group.color ? { color: group.color } : undefined}>
              {group.label} — {group.members.length}
            </h4>
            {group.members.map((member) => {
              const timedOut = member.timeoutUntil && member.timeoutUntil > Date.now();
              return (
                <button
                  key={member.id}
                  type="button"
                  className={`member-row ${timedOut ? 'muted' : ''}`}
                  onClick={() => onOpenUser(member)}
                >
                  <Avatar user={member} size={32} />
                  <div className="member-text">
                    <strong style={group.color ? { color: group.color } : undefined}>
                      {member.displayName || member.username}
                    </strong>
                    <span className="member-sub">
                      {member.isBot ? <span className="pill gold">{L('bot', 'BOT')}</span> : null}
                      {(member.badges || []).map((badge) => (
                        <span key={badge} className="pill">
                          {badge}
                        </span>
                      ))}
                      {timedOut ? <span className="pill danger">{t('timeout')}</span> : null}
                      {member.id === me?.id ? <span className="pill ok">{t('you')}</span> : null}
                    </span>
                  </div>
                </button>
              );
            })}
          </section>
        ))}
      </div>
    </aside>
  );
}
