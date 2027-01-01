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
  onSwitchAccount
}) {
  const { t } = useL10n();
  const initial = (profile?.displayname || me?.userId || '?').replace(/^@/, '').charAt(0).toUpperCase();
  const isOnline = syncState === 'SYNCING' || syncState === 'PREPARED';

  return (
    <nav className="wc-rail bp6-dark">
      <div className="wc-rail-top">
        <Tooltip content={t('{name} · Click to view profile', { name: profile?.displayname || me?.userId })} position={Position.RIGHT}>
          <div
            className="wc-avatar wc-avatar-clickable wc-desktop-only-rail"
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
          className={`wc-rail-btn wc-mobile-only-rail ${activeNav === 'me' ? 'active' : ''}`}
          intent={activeNav === 'me' ? Intent.PRIMARY : Intent.NONE}
          onClick={() => onSelectNav('me')}
          title={t('Me')}
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="user" size={18} />
            <span className="wc-rail-label">{t('Me')}</span>
          </div>
        </Button>

        <Button
          variant="minimal"
          className="wc-rail-btn wc-desktop-only-rail"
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
          className="wc-rail-btn wc-desktop-only-rail"
          onClick={onOpenSettings}
          title={t('Diagnostic Logs')}
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="console" size={18} />
            <span className="wc-rail-label">{t('Logs')}</span>
          </div>
        </Button>
      </div>

      <div className="wc-rail-bottom wc-desktop-only-rail">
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
        {/* 退出登录入口已移至「个人资料 → 安全与通知」卡片，避免侧边栏误触 */}
      </div>
    </nav>
  );
}
