import React from 'react';
import { Button, Icon, Intent, Tag, Tooltip, Position } from '@blueprintjs/core';
import { useL10n } from '../l10n';

export default function SidebarNav({
  me,
  profile,
  avatarObjectUrl,
  syncState,
  activeNav,
  onSelectNav,
  totalUnread,
  onOpenProfile,
  onOpenSearch,
  onOpenSettings,
  onSwitchAccount,
  onLogout
}) {
  const { t } = useL10n();
  const initial = (profile?.displayname || me?.userId || '?').replace(/^@/, '').charAt(0).toUpperCase();
  const isOnline = syncState === 'SYNCING' || syncState === 'PREPARED';

  return (
    <nav className="wc-rail bp6-dark">
      <div className="wc-rail-top">
        <Tooltip content={t('{name} · Click to view profile', { name: profile?.displayname || me?.userId })} position={Position.RIGHT}>
          <div
            className="wc-avatar wc-avatar-clickable"
            onClick={onOpenProfile}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onOpenProfile?.();
            }}
          >
            {avatarObjectUrl ? <img src={avatarObjectUrl} alt="avatar" /> : initial}
            <span className={`wc-status-dot ${isOnline ? 'online' : 'offline'}`} />
          </div>
        </Tooltip>

        <Button
          variant="minimal"
          className={`wc-rail-btn ${activeNav === 'messages' ? 'active' : ''}`}
          intent={activeNav === 'messages' ? Intent.PRIMARY : Intent.NONE}
          onClick={() => onSelectNav('messages')}
          title={t('Messages')}
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="chat" size={18} />
            <span className="wc-rail-label">{t('Messages')}</span>
            {totalUnread > 0 && (
              <Tag round intent={Intent.DANGER} className="wc-rail-badge">
                {totalUnread > 99 ? '99+' : totalUnread}
              </Tag>
            )}
          </div>
        </Button>

        <Button
          variant="minimal"
          className={`wc-rail-btn ${activeNav === 'contacts' ? 'active' : ''}`}
          intent={activeNav === 'contacts' ? Intent.PRIMARY : Intent.NONE}
          onClick={() => onSelectNav('contacts')}
          title={t('Contacts')}
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="people" size={18} />
            <span className="wc-rail-label">{t('Contacts')}</span>
          </div>
        </Button>

        <Button
          variant="minimal"
          className="wc-rail-btn"
          onClick={onOpenSearch}
          title={t('Search chat history (Ctrl/Cmd + K)')}
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="search" size={18} />
            <span className="wc-rail-label">{t('Search')}</span>
          </div>
        </Button>

        <Button
          variant="minimal"
          className="wc-rail-btn"
          onClick={onOpenSettings}
          title={t('Diagnostic Logs')}
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="console" size={18} />
            <span className="wc-rail-label">{t('Logs')}</span>
          </div>
        </Button>
      </div>

      <div className="wc-rail-bottom">
        {!me?.memoryMode && (
          <Button
            variant="minimal"
            className="wc-rail-btn"
            onClick={onSwitchAccount}
            title={t('Keep current session and switch account')}
          >
            <div className="wc-rail-btn-inner">
              <Icon icon="swap-horizontal" size={18} />
              <span className="wc-rail-label">{t('Switch')}</span>
            </div>
          </Button>
        )}
        <Button
          variant="minimal"
          intent={Intent.DANGER}
          className="wc-rail-btn danger"
          onClick={onLogout}
          title={t('Log out and clear local encryption cache')}
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="power" size={18} />
            <span className="wc-rail-label">{t('Log out')}</span>
          </div>
        </Button>
      </div>
    </nav>
  );
}
