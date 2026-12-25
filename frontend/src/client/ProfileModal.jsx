import React, { useState, useRef } from 'react';
import {
  Button,
  Callout,
  Checkbox,
  Dialog,
  FormGroup,
  Icon,
  InputGroup,
  Intent,
  Spinner,
  Tag
} from '@blueprintjs/core';

export default function ProfileModal({
  me,
  baseUrl,
  profile,
  avatarObjectUrl,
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

  const cleanBase = (baseUrl || '').replace(/\/$/, '');
  const shownName = profile?.displayname || me?.userId || '';
  const initial = shownName.replace(/^@/, '').trim();
  const initialChar = (Array.from(initial).pop() || '?').toUpperCase();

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
      style={{ width: '420px', maxWidth: '94vw', padding: 0, overflow: 'hidden', borderRadius: '14px' }}
    >
      {/* Top Banner */}
      <div className="wc-prof-banner">
        <Button
          minimal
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
                  <Button small intent={Intent.PRIMARY} type="submit" loading={savingName} text="保存" />
                  <Button small minimal text="取消" onClick={() => { setEditingName(false); setDisplayName(profile?.displayname || ''); }} />
                </form>
              ) : (
                <div className="wc-prof-row-val">
                  <span>{profile?.displayname || '未设置'}</span>
                  <Button small minimal icon="edit" onClick={() => setEditingName(true)} title="修改昵称" />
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
                <Tag minimal intent={Intent.SUCCESS} icon="lock">Rust Crypto 已就绪</Tag>
              </span>
            </div>
          </div>
        ) : (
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
        )}
      </div>
    </Dialog>
  );
}
