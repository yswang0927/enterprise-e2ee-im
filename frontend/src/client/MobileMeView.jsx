import React from 'react';
import { Button, Card, Icon, Intent, Tag } from '@blueprintjs/core';
import { useL10n } from '../l10n';

export default function MobileMeView({
  me,
  profile,
  avatarObjectUrl,
  syncState,
  backupVersion,
  onOpenProfile,
  onOpenSecurity,
  onOpenSearch,
  onOpenLogs,
  onSwitchAccount
}) {
  const { t } = useL10n();
  const displayName = profile?.displayname || me?.userId || '?';
  const initial = displayName.replace(/^@/, '').charAt(0).toUpperCase();
  const isOnline = syncState === 'SYNCING' || syncState === 'PREPARED';

  return (
    <div className="wc-me-view">
      <div className="wc-mobile-page-header">
        <span className="wc-mobile-page-title">{t('Me')}</span>
      </div>

      <div className="wc-me-scroll">
        <Card className="wc-me-profile-card" interactive onClick={onOpenProfile}>
          <div className="wc-me-profile-row">
            <div className="wc-me-avatar">
              {avatarObjectUrl ? <img src={avatarObjectUrl} alt="avatar" /> : initial}
              <span className={`wc-status-dot ${isOnline ? 'online' : 'offline'}`} />
            </div>
            <div className="wc-me-info">
              <div className="wc-me-name">{displayName}</div>
              <div className="wc-me-id">{me?.userId}</div>
              <div className="wc-me-badges">
                <Tag minimal intent={isOnline ? Intent.SUCCESS : Intent.WARNING}>
                  {isOnline ? t('Online') : syncState || 'CONNECTING'}
                </Tag>
                <Tag minimal intent={backupVersion ? Intent.SUCCESS : Intent.WARNING} icon="shield">
                  {backupVersion ? t('Backup enabled') : t('No key backup')}
                </Tag>
              </div>
            </div>
            <Icon icon="chevron-right" className="wc-me-chevron" />
          </div>
        </Card>

        <Card className="wc-me-menu-card">
          <div className="wc-me-menu-item" onClick={onOpenProfile} role="button" tabIndex={0}>
            <div className="wc-me-menu-left">
              <Icon icon="user" intent={Intent.PRIMARY} />
              <span>{t('Profile & Account')}</span>
            </div>
            <Icon icon="chevron-right" className="wc-me-chevron" />
          </div>

          <div className="wc-me-menu-item" onClick={onOpenSecurity} role="button" tabIndex={0}>
            <div className="wc-me-menu-left">
              <Icon icon="shield" intent={Intent.SUCCESS} />
              <span>{t('Security & Notifications')}</span>
            </div>
            <Icon icon="chevron-right" className="wc-me-chevron" />
          </div>

          <div className="wc-me-menu-item" onClick={onOpenSearch} role="button" tabIndex={0}>
            <div className="wc-me-menu-left">
              <Icon icon="search" />
              <span>{t('Search')}</span>
            </div>
            <Icon icon="chevron-right" className="wc-me-chevron" />
          </div>

          <div className="wc-me-menu-item" onClick={onOpenLogs} role="button" tabIndex={0}>
            <div className="wc-me-menu-left">
              <Icon icon="console" />
              <span>{t('Diagnostic Logs')}</span>
            </div>
            <Icon icon="chevron-right" className="wc-me-chevron" />
          </div>
        </Card>

        {!me?.memoryMode && (
          <div className="wc-me-actions">
            <Button
              fill
              large
              icon="swap-horizontal"
              text={t('Keep current session and switch account')}
              onClick={onSwitchAccount}
            />
          </div>
        )}
      </div>
    </div>
  );
}
