import React, { useState, useRef, useEffect, useCallback, useSyncExternalStore } from 'react';
import {
  Button,
  Callout,
  Card,
  Checkbox,
  Dialog,
  FormGroup,
  HTMLSelect,
  Icon,
  InputGroup,
  Intent,
  Spinner,
  Switch,
  Tag
} from '@blueprintjs/core';
import {
  getNotificationPermission,
  isDesktop,
  requestNotificationPermission,
  showDesktopNotification
} from '../platform/bridge.js';
import { useL10n } from '../l10n';
import { formatFileSize } from '../cryptoMedia.js';
import { clearMediaCache, getMediaCacheUsage } from '../platform/mediaCache.js';
import { getTheme, setTheme, subscribeTheme } from './theme.js';

export default function ProfileModal({
  me,
  baseUrl,
  profile,
  avatarObjectUrl,
  syncState,
  backupVersion,
  backupBusy,
  notificationsEnabled,
  onToggleNotifications,
  onSetupKeyBackup,
  onOpenRestoreKey,
  onProfileUpdated,
  onLog,
  onClose
}) {
  const { t, lang, setLang } = useL10n();
  const theme = useSyncExternalStore(subscribeTheme, getTheme);
  const [activeTab, setActiveTab] = useState('info');
  const [displayName, setDisplayName] = useState(profile?.displayname || '');
  const [editingName, setEditingName] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [logoutDevices, setLogoutDevices] = useState(true);
  const [changingPwd, setChangingPwd] = useState(false);

  const [feedback, setFeedback] = useState(null);
  const fileRef = useRef(null);

  const [perm, setPerm] = useState(() => getNotificationPermission());
  const [testHint, setTestHint] = useState('');

  // 媒体缓存占用与清除
  const [mediaUsage, setMediaUsage] = useState(null);
  const [clearingMedia, setClearingMedia] = useState(false);

  const refreshMediaUsage = useCallback(async () => {
    try {
      const bytes = await getMediaCacheUsage(me?.userId);
      setMediaUsage(bytes);
    } catch (_) {
      setMediaUsage(null);
    }
  }, [me?.userId]);

  useEffect(() => {
    refreshMediaUsage();
  }, [refreshMediaUsage]);

  const handleClearMediaCache = async () => {
    setClearingMedia(true);
    try {
      await clearMediaCache(me?.userId);
      await refreshMediaUsage();
      setFeedback({ intent: Intent.SUCCESS, text: t('Media cache cleared') });
    } catch (_) {
      setFeedback({ intent: Intent.DANGER, text: t('Failed to clear media cache') });
    } finally {
      setClearingMedia(false);
    }
  };

  const cleanBase = (baseUrl || '').replace(/\/$/, '');
  const shownName = profile?.displayname || me?.userId || '';
  const initial = shownName.replace(/^@/, '').trim();
  const initialChar = (Array.from(initial).pop() || '?').toUpperCase();

  const handleRequestAndTest = async () => {
    setTestHint('');
    let currentPerm = perm;
    if (currentPerm === 'default') {
      currentPerm = await requestNotificationPermission();
      setPerm(currentPerm);
    }
    if (currentPerm !== 'granted') {
      setTestHint(
        currentPerm === 'denied'
          ? t('Browser blocked notification permission (allow notifications via the lock icon in the address bar, or confirm HTTPS / localhost access)')
          : t('Desktop notifications are not supported in this browser environment')
      );
      return;
    }
    const res = showDesktopNotification({
      title: t('Enterprise E2EE IM Test Notification'),
      body: t('If you see this popup, both browser and system notifications are working!'),
      force: true
    });
    if (!res?.ok) {
      setTestHint(t('Send failed: {reason}', { reason: res?.reason || t('Unknown reason') }));
    } else {
      setTestHint(t('System notification API called; if no popup appeared, check browser notification permissions or Do Not Disturb in macOS/Windows system settings.'));
    }
  };

  const handleAvatarFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setFeedback({ intent: Intent.WARNING, text: t('Please select an image file as your avatar') });
      return;
    }

    setUploadingAvatar(true);
    setFeedback(null);
    try {
      const buf = await file.arrayBuffer();
      const uploadRes = await fetch(
        `${cleanBase}/_matrix/media/v3/upload?filename=${encodeURIComponent(file.name || 'avatar.png')}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${me.accessToken}`,
            'Content-Type': file.type || 'image/png'
          },
          body: buf
        }
      );
      const uploadJson = await uploadRes.json().catch(() => ({}));
      if (!uploadRes.ok || !uploadJson.content_uri) {
        throw new Error(uploadJson.error || t('Avatar upload failed ({status})', { status: uploadRes.status }));
      }

      const mxcUrl = uploadJson.content_uri;
      const putRes = await fetch(
        `${cleanBase}/_matrix/client/v3/profile/${encodeURIComponent(me.userId)}/avatar_url`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${me.accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ avatar_url: mxcUrl })
        }
      );
      if (!putRes.ok) {
        const errJson = await putRes.json().catch(() => ({}));
        throw new Error(errJson.error || t('Failed to update avatar ({status})', { status: putRes.status }));
      }

      onProfileUpdated?.({
        displayname: profile?.displayname || displayName,
        avatarUrl: mxcUrl
      });
      onLog?.(t('Profile avatar updated'), 'ok');
      setFeedback({ intent: Intent.SUCCESS, text: t('Avatar updated') });
    } catch (err) {
      setFeedback({ intent: Intent.DANGER, text: err.message || t('Failed to update avatar') });
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveDisplayName = async (e) => {
    e.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed) {
      setFeedback({ intent: Intent.WARNING, text: t('Display name cannot be empty') });
      return;
    }
    setSavingName(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `${cleanBase}/_matrix/client/v3/profile/${encodeURIComponent(me.userId)}/displayname`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${me.accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ displayname: trimmed })
        }
      );
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || t('Failed to update display name ({status})', { status: res.status }));
      }
      onProfileUpdated?.({
        displayname: trimmed,
        avatarUrl: profile?.avatarUrl || null
      });
      setEditingName(false);
      onLog?.(t('Display name updated to {name}', { name: trimmed }), 'ok');
      setFeedback({ intent: Intent.SUCCESS, text: t('Display name saved') });
    } catch (err) {
      setFeedback({ intent: Intent.DANGER, text: err.message || t('Save failed') });
    } finally {
      setSavingName(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    setFeedback(null);
    if (!oldPassword) {
      setFeedback({ intent: Intent.WARNING, text: t('Please enter your current password') });
      return;
    }
    if (newPassword.length < 8) {
      setFeedback({ intent: Intent.WARNING, text: t('New password must be at least 8 characters') });
      return;
    }
    if (newPassword !== confirmPassword) {
      setFeedback({ intent: Intent.WARNING, text: t('The two new passwords do not match') });
      return;
    }

    setChangingPwd(true);
    try {
      const res = await fetch(`${cleanBase}/_matrix/client/v3/account/password`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${me.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          new_password: newPassword,
          logout_devices: logoutDevices,
          auth: {
            type: 'm.login.password',
            password: oldPassword,
            identifier: { type: 'm.id.user', user: me.userId }
          }
        })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || t('Failed to change password ({status})', { status: res.status }));
      }
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onLog?.(t('Account password changed successfully'), 'ok');
      setFeedback({
        intent: Intent.SUCCESS,
        text: logoutDevices ? t('Password changed; other logged-in devices have been signed out') : t('Password changed successfully')
      });
    } catch (err) {
      setFeedback({ intent: Intent.DANGER, text: err.message || t('Failed to change password') });
    } finally {
      setChangingPwd(false);
    }
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      className="wc-im-profile-dialog"
      style={{ width: '560px', maxWidth: '94vw', padding: 0, overflow: 'hidden', borderRadius: '14px' }}
    >
      {/* Top Banner */}
      <div className="wc-prof-banner">
        <Button
          variant="minimal"
          icon="cross"
          className="wc-prof-close"
          onClick={onClose}
          title={t('Close')}
        />
      </div>

      {/* Overlapping Avatar + Identity Header */}
      <div className="wc-prof-hero">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleAvatarFileChange}
        />
        <div
          className="wc-prof-avatar-wrap"
          onClick={() => !uploadingAvatar && fileRef.current?.click()}
          title={t('Click to change avatar')}
        >
          {avatarObjectUrl ? (
            <img src={avatarObjectUrl} alt="avatar" />
          ) : (
            <span>{initialChar}</span>
          )}
          <div className="wc-prof-avatar-cam">
            {uploadingAvatar ? <Spinner size={14} intent={Intent.NONE} /> : <Icon icon="camera" size={12} />}
          </div>
        </div>

        <div className="wc-prof-identity">
          <div className="wc-prof-name-row">
            <span className="wc-prof-name">{shownName}</span>
            <Tag minimal round intent={Intent.SUCCESS} className="wc-prof-online-tag">{t('Online')}</Tag>
          </div>
          <div className="wc-prof-uid">{me?.userId}</div>
        </div>
      </div>

      {/* Segmented Switch */}
      <div className="wc-prof-seg-wrap">
        <div className="wc-prof-seg">
          <button
            type="button"
            className={`wc-prof-seg-btn ${activeTab === 'info' ? 'active' : ''}`}
            onClick={() => { setActiveTab('info'); setFeedback(null); }}
          >
            <Icon icon="user" size={13} /> {t('Basic Info')}
          </button>
          <button
            type="button"
            className={`wc-prof-seg-btn ${activeTab === 'password' ? 'active' : ''}`}
            onClick={() => { setActiveTab('password'); setFeedback(null); }}
          >
            <Icon icon="key" size={13} /> {t('Change Password')}
          </button>
          <button
            type="button"
            className={`wc-prof-seg-btn ${activeTab === 'security' ? 'active' : ''}`}
            onClick={() => { setActiveTab('security'); setFeedback(null); setTestHint(''); }}
          >
            <Icon icon="shield" size={13} /> {t('Security & Notifications')}
          </button>
        </div>
      </div>

      {/* Content Area */}
      <div className="wc-prof-body">
        {feedback && (
          <Callout intent={feedback.intent} style={{ marginBottom: '12px', padding: '8px 12px' }}>
            {feedback.text}
          </Callout>
        )}

        {activeTab === 'info' ? (
          <div className="wc-prof-info-list">
            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="id-number" size={13} /> {t('Display Name')}
              </span>
              {editingName ? (
                <form onSubmit={handleSaveDisplayName} className="wc-prof-inline-edit">
                  <InputGroup
                    small
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={t('Enter display name')}
                    autoFocus
                  />
                  <Button size="small" intent={Intent.PRIMARY} type="submit" loading={savingName} text={t('Save')} />
                  <Button size="small" variant="minimal" text={t('Cancel')} onClick={() => { setEditingName(false); setDisplayName(profile?.displayname || ''); }} />
                </form>
              ) : (
                <div className="wc-prof-row-val">
                  <span>{profile?.displayname || t('Not set')}</span>
                  <Button size="small" variant="minimal" icon="edit" onClick={() => setEditingName(true)} title={t('Edit display name')} />
                </div>
              )}
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="at" size={13} /> Matrix ID
              </span>
              <span className="wc-prof-row-val mono">{me?.userId}</span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="desktop" size={13} /> {t('Current Device')}
              </span>
              <span className="wc-prof-row-val">
                <Tag minimal>{me?.deviceId}</Tag>
              </span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="globe-network" size={13} /> {t('Server')}
              </span>
              <span className="wc-prof-row-val mono">{cleanBase}</span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="shield" size={13} /> {t('End-to-End Encryption')}
              </span>
              <span className="wc-prof-row-val">
                <Tag minimal intent={Intent.SUCCESS} icon="lock">{t('Ready')}</Tag>
              </span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="pulse" size={13} /> {t('Sync Status')}
              </span>
              <span className="wc-prof-row-val">
                <Tag minimal intent={syncState === 'SYNCING' || syncState === 'PREPARED' ? Intent.SUCCESS : Intent.NONE}>
                  {syncState || 'STOPPED'}
                </Tag>
              </span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="translate" size={13} /> {t('Interface Language')}
              </span>
              <span className="wc-prof-row-val">
                <HTMLSelect
                  small
                  fill={false}
                  value={lang}
                  onChange={(e) => setLang(e.target.value)}
                  options={[
                    { value: 'zh-CN', label: '简体中文' },
                    { value: 'en', label: 'English' }
                  ]}
                  aria-label={t('Interface Language')}
                />
              </span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="contrast" size={13} /> {t('Interface Theme')}
              </span>
              <span className="wc-prof-row-val">
                <HTMLSelect
                  small
                  fill={false}
                  value={theme}
                  onChange={(e) => setTheme(e.target.value)}
                  options={[
                    { value: 'light', label: t('Light') },
                    { value: 'dark', label: t('Dark') },
                    { value: 'system', label: t('Follow System') }
                  ]}
                  aria-label={t('Interface Theme')}
                />
              </span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="database" size={13} /> {t('Media Cache')}
              </span>
              <span className="wc-prof-row-val">
                <span style={{ marginRight: '8px' }}>
                  {mediaUsage == null ? '—' : formatFileSize(mediaUsage)}
                </span>
                <Button
                  size="small"
                  variant="minimal"
                  icon="trash"
                  intent="warning"
                  loading={clearingMedia}
                  disabled={mediaUsage === 0}
                  title={t('Clear decrypted media cache for this account')}
                  onClick={handleClearMediaCache}
                >
                  {t('Clear')}
                </Button>
              </span>
            </div>
          </div>
        ) : activeTab === 'password' ? (
          <form onSubmit={handleChangePassword} className="wc-prof-pwd-form">
            <FormGroup label={t('Current Password')} labelFor="pwd-old" style={{ marginBottom: '10px' }}>
              <InputGroup
                id="pwd-old"
                type="password"
                leftIcon="lock"
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                placeholder={t('Enter current login password')}
                required
              />
            </FormGroup>
            <FormGroup label={t('New Password')} labelFor="pwd-new" helperText={t('At least 8 characters')} style={{ marginBottom: '10px' }}>
              <InputGroup
                id="pwd-new"
                type="password"
                leftIcon="key"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={t('Enter new password')}
                required
              />
            </FormGroup>
            <FormGroup label={t('Confirm New Password')} labelFor="pwd-confirm" style={{ marginBottom: '10px' }}>
              <InputGroup
                id="pwd-confirm"
                type="password"
                leftIcon="tick-circle"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={t('Enter new password again')}
                required
              />
            </FormGroup>
            <Checkbox
              checked={logoutDevices}
              onChange={(e) => setLogoutDevices(e.target.checked)}
              label={t('Sign out other logged-in devices after changing')}
              style={{ marginBottom: '14px' }}
            />
            <Button
              fill
              type="submit"
              intent={Intent.PRIMARY}
              loading={changingPwd}
              text={t('Confirm Password Change')}
            />
          </form>
        ) : (
          <div className="wc-prof-security">
            <Card compact={true}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontWeight:'bold' }}>
                  <Icon icon="notifications" size={14} style={{ marginRight: '6px' }} /> {t('System Notifications')}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {!isDesktop() && (
                    <Button
                      size="small"
                      intent={perm === 'granted' ? Intent.SUCCESS : perm === 'denied' ? Intent.WARNING : Intent.PRIMARY}
                      text={
                        perm === 'granted'
                          ? t('Test Notification')
                          : perm === 'denied'
                            ? t('Blocked by browser')
                            : t('Authorize & Test Notification')
                      }
                      onClick={handleRequestAndTest}
                    />
                  )}
                  <Switch
                    checked={notificationsEnabled}
                    onChange={(e) => onToggleNotifications(e.target.checked)}
                    style={{ marginBottom: 0 }}
                  />
                </div>
              </div>
              <div style={{ fontSize: '12px', color: 'var(--wc-text-2)', marginTop: '4px' }}>
                {t('Popups for new messages and taskbar alerts')}
              </div>
              {testHint && (
                <Callout compact={true} intent={perm === 'denied' ? Intent.WARNING : Intent.PRIMARY} style={{ fontSize: '12px', marginTop: '6px' }}>
                  {testHint}
                </Callout>
              )}
            </Card>

            <Card compact={true} className="wc-prof-backup">
              <div className="wc-prof-backup-head">
                <div className="wc-prof-backup-title">
                  <Icon icon="shield" size={15} /> {t('Server-Side Encrypted Key Backup')}
                </div>
                <Tag minimal round intent={backupVersion ? Intent.SUCCESS : Intent.WARNING}>
                  {backupVersion ? t('Enabled · v{version}', { version: backupVersion }) : t('Disabled')}
                </Tag>
              </div>

              <Callout
                intent={backupVersion ? Intent.SUCCESS : Intent.WARNING}
                icon={backupVersion ? 'endorsed' : 'warning-sign'}
                className="wc-prof-backup-status"
              >
                {backupVersion
                  ? t('Key backup is enabled (version v{version}); local historical keys are automatically encrypted and uploaded. Enter your recovery key on a new device to restore history.', { version: backupVersion })
                  : t('Key backup is not enabled; if you clear local encrypted data, historical encrypted messages can never be decrypted.')}
              </Callout>

              {!backupVersion && (
                <div>
                  <p className="wc-prof-backup-desc">
                    {t('End-to-end encrypted messages are only decrypted on your device. Replacing devices, clearing local data, or logging out loses the session keys stored locally, making historical messages undecryptable. Enabling backup safely escrows session keys to the server so you can restore all history when logging in on a new device.')}
                  </p>

                  <div className="wc-prof-backup-points">
                    <div className="wc-prof-backup-point">
                      <Icon icon="lock" size={13} intent={Intent.SUCCESS} />
                      <span>{t('Keys are first encrypted locally with your recovery key; the server only stores ciphertext and cannot read chat content.')}</span>
                    </div>
                    <div className="wc-prof-backup-point">
                      <Icon icon="key" size={13} intent={Intent.WARNING} />
                      <span>{t('The recovery key is the only credential to unlock your backup; the server never stores it in plaintext. Keep it offline and do not share it with anyone!')}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="wc-prof-backup-actions">
                <Button
                  intent={Intent.PRIMARY}
                  loading={backupBusy}
                  text={backupVersion ? t('Reset Backup') : t('Enable Key Backup')}
                  onClick={onSetupKeyBackup}
                />
                <Button
                  icon="key"
                  disabled={backupBusy}
                  text={t('Restore History')}
                  onClick={onOpenRestoreKey}
                />
              </div>
              <div className="wc-prof-backup-footnote">
                {t('Enabling or resetting backup generates a new recovery key; write it down and save it immediately.')}
              </div>
            </Card>
          </div>
        )}
      </div>
    </Dialog>
  );
}
