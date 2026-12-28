import React, { useState, useRef } from 'react';
import {
  Button,
  Callout,
  Card,
  Checkbox,
  Dialog,
  FormGroup,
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
          ? '浏览器已拦截通知权限（请在地址栏左侧锁图标中允许通知，或确认使用 HTTPS / localhost 访问）'
          : '当前浏览器环境不支持桌面通知'
      );
      return;
    }
    const res = showDesktopNotification({
      title: 'Enterprise E2EE IM 测试通知',
      body: '如果您看到这条弹窗，说明浏览器与系统通知均已正常！',
      force: true
    });
    if (!res?.ok) {
      setTestHint(`发送失败: ${res?.reason || '未知原因'}`);
    } else {
      setTestHint('已调用系统通知接口；若仍未弹出，请检查 macOS/Windows 系统设置中的浏览器通知权限或勿扰模式。');
    }
  };

  const handleAvatarFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setFeedback({ intent: Intent.WARNING, text: '请选择图片格式文件作为头像' });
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
        throw new Error(uploadJson.error || `头像上传失败 (${uploadRes.status})`);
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
        throw new Error(errJson.error || `更新头像失败 (${putRes.status})`);
      }

      onProfileUpdated?.({
        displayname: profile?.displayname || displayName,
        avatarUrl: mxcUrl
      });
      onLog?.('个人头像已更新', 'ok');
      setFeedback({ intent: Intent.SUCCESS, text: '头像已更新' });
    } catch (err) {
      setFeedback({ intent: Intent.DANGER, text: err.message || '头像更新失败' });
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveDisplayName = async (e) => {
    e.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed) {
      setFeedback({ intent: Intent.WARNING, text: '昵称不能为空' });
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
        throw new Error(errJson.error || `更新昵称失败 (${res.status})`);
      }
      onProfileUpdated?.({
        displayname: trimmed,
        avatarUrl: profile?.avatarUrl || null
      });
      setEditingName(false);
      onLog?.(`个人昵称已更新为 ${trimmed}`, 'ok');
      setFeedback({ intent: Intent.SUCCESS, text: '昵称已保存' });
    } catch (err) {
      setFeedback({ intent: Intent.DANGER, text: err.message || '保存失败' });
    } finally {
      setSavingName(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    setFeedback(null);
    if (!oldPassword) {
      setFeedback({ intent: Intent.WARNING, text: '请输入当前密码' });
      return;
    }
    if (newPassword.length < 8) {
      setFeedback({ intent: Intent.WARNING, text: '新密码长度不能少于 8 位' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setFeedback({ intent: Intent.WARNING, text: '两次输入的新密码不一致' });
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
        throw new Error(json.error || `修改密码失败 (${res.status})`);
      }
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onLog?.('账号密码修改成功', 'ok');
      setFeedback({
        intent: Intent.SUCCESS,
        text: logoutDevices ? '密码已修改，其他已登录设备已下线' : '密码修改成功'
      });
    } catch (err) {
      setFeedback({ intent: Intent.DANGER, text: err.message || '修改密码失败' });
    } finally {
      setChangingPwd(false);
    }
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      className="wc-im-profile-dialog"
      style={{ width: '460px', maxWidth: '94vw', padding: 0, overflow: 'hidden', borderRadius: '14px' }}
    >
      {/* Top Banner */}
      <div className="wc-prof-banner">
        <Button
          variant="minimal"
          icon="cross"
          className="wc-prof-close"
          onClick={onClose}
          title="关闭"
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
          title="点击更换头像"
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
            <Tag minimal round intent={Intent.SUCCESS} className="wc-prof-online-tag">在线</Tag>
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
            <Icon icon="user" size={13} /> 基本资料
          </button>
          <button
            type="button"
            className={`wc-prof-seg-btn ${activeTab === 'password' ? 'active' : ''}`}
            onClick={() => { setActiveTab('password'); setFeedback(null); }}
          >
            <Icon icon="key" size={13} /> 修改密码
          </button>
          <button
            type="button"
            className={`wc-prof-seg-btn ${activeTab === 'security' ? 'active' : ''}`}
            onClick={() => { setActiveTab('security'); setFeedback(null); setTestHint(''); }}
          >
            <Icon icon="shield" size={13} /> 安全与通知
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
                <Icon icon="id-number" size={13} /> 昵称
              </span>
              {editingName ? (
                <form onSubmit={handleSaveDisplayName} className="wc-prof-inline-edit">
                  <InputGroup
                    small
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="输入昵称"
                    autoFocus
                  />
                  <Button size="small" intent={Intent.PRIMARY} type="submit" loading={savingName} text="保存" />
                  <Button size="small" variant="minimal" text="取消" onClick={() => { setEditingName(false); setDisplayName(profile?.displayname || ''); }} />
                </form>
              ) : (
                <div className="wc-prof-row-val">
                  <span>{profile?.displayname || '未设置'}</span>
                  <Button size="small" variant="minimal" icon="edit" onClick={() => setEditingName(true)} title="修改昵称" />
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
                <Icon icon="desktop" size={13} /> 当前设备
              </span>
              <span className="wc-prof-row-val">
                <Tag minimal>{me?.deviceId}</Tag>
              </span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="globe-network" size={13} /> 服务器
              </span>
              <span className="wc-prof-row-val mono">{cleanBase}</span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="shield" size={13} /> 端到端加密
              </span>
              <span className="wc-prof-row-val">
                <Tag minimal intent={Intent.SUCCESS} icon="lock">已就绪</Tag>
              </span>
            </div>

            <div className="wc-prof-row">
              <span className="wc-prof-row-label">
                <Icon icon="pulse" size={13} /> 同步状态
              </span>
              <span className="wc-prof-row-val">
                <Tag minimal intent={syncState === 'SYNCING' || syncState === 'PREPARED' ? Intent.SUCCESS : Intent.NONE}>
                  {syncState || 'STOPPED'}
                </Tag>
              </span>
            </div>
          </div>
        ) : activeTab === 'password' ? (
          <form onSubmit={handleChangePassword} className="wc-prof-pwd-form">
            <FormGroup label="当前密码" labelFor="pwd-old" style={{ marginBottom: '10px' }}>
              <InputGroup
                id="pwd-old"
                type="password"
                leftIcon="lock"
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                placeholder="输入当前登录密码"
                required
              />
            </FormGroup>
            <FormGroup label="新密码" labelFor="pwd-new" helperText="至少 8 位字符" style={{ marginBottom: '10px' }}>
              <InputGroup
                id="pwd-new"
                type="password"
                leftIcon="key"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="输入新密码"
                required
              />
            </FormGroup>
            <FormGroup label="确认新密码" labelFor="pwd-confirm" style={{ marginBottom: '10px' }}>
              <InputGroup
                id="pwd-confirm"
                type="password"
                leftIcon="tick-circle"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次输入新密码"
                required
              />
            </FormGroup>
            <Checkbox
              checked={logoutDevices}
              onChange={(e) => setLogoutDevices(e.target.checked)}
              label="修改后下线其他已登录设备"
              style={{ marginBottom: '14px' }}
            />
            <Button
              fill
              type="submit"
              intent={Intent.PRIMARY}
              loading={changingPwd}
              text="确认修改密码"
            />
          </form>
        ) : (
          <div className="wc-prof-security">
            <Card compact={true}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontWeight:'bold' }}>
                  <Icon icon="notifications" size={14} style={{ marginRight: '6px' }} /> 系统通知提醒
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {!isDesktop() && (
                    <Button
                      size="small"
                      intent={perm === 'granted' ? Intent.SUCCESS : perm === 'denied' ? Intent.WARNING : Intent.PRIMARY}
                      text={
                        perm === 'granted'
                          ? '测试通知'
                          : perm === 'denied'
                            ? '已被浏览器拦截'
                            : '授权并测试通知'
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
              <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '4px' }}>
                新消息弹窗与任务栏提示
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
                  <Icon icon="shield" size={15} /> 服务端加密密钥备份
                </div>
                <Tag minimal round intent={backupVersion ? Intent.SUCCESS : Intent.WARNING}>
                  {backupVersion ? `已开启 · v${backupVersion}` : '未开启'}
                </Tag>
              </div>

              <Callout
                intent={backupVersion ? Intent.SUCCESS : Intent.WARNING}
                icon={backupVersion ? 'endorsed' : 'warning-sign'}
                className="wc-prof-backup-status"
              >
                {backupVersion
                  ? `密钥备份已启用（版本 v${backupVersion}），本机历史密钥会自动加密上传；在新设备输入恢复密钥即可恢复历史消息。`
                  : '当前尚未开启密钥备份，一旦清除本机加密数据，历史加密消息将永久无法解密。'}
              </Callout>

              {!backupVersion && (
                <div>
                  <p className="wc-prof-backup-desc">
                    端到端加密消息仅在您的设备上解密。更换设备、清理本地数据或退出登录后，
                    本机保存的会话密钥会丢失，历史加密消息将无法再解密。
                    开启备份后，可将会话密钥安全托管至服务端，在新设备登录时恢复全部历史消息。
                  </p>

                  <div className="wc-prof-backup-points">
                    <div className="wc-prof-backup-point">
                      <Icon icon="lock" size={13} intent={Intent.SUCCESS} />
                      <span>密钥先在本机用恢复密钥加密，服务端仅存密文，无法读取聊天内容。</span>
                    </div>
                    <div className="wc-prof-backup-point">
                      <Icon icon="key" size={13} intent={Intent.WARNING} />
                      <span>恢复密钥是解锁备份的唯一凭证，服务端不保存明文，请务必离线妥善保管，不要与他人分享！</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="wc-prof-backup-actions">
                <Button
                  intent={Intent.PRIMARY}
                  loading={backupBusy}
                  text={backupVersion ? '重置备份' : '开启密钥备份'}
                  onClick={onSetupKeyBackup}
                />
                <Button
                  icon="key"
                  disabled={backupBusy}
                  text="恢复历史消息"
                  onClick={onOpenRestoreKey}
                />
              </div>
              <div className="wc-prof-backup-footnote">
                开启或重置备份时会生成一把新的恢复密钥，请立即抄录保存。
              </div>
            </Card>
          </div>
        )}
      </div>
    </Dialog>
  );
}
