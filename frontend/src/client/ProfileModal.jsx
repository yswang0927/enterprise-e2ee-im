import React, { useState, useRef } from 'react';
import {
  Button,
  Callout,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  FormGroup,
  InputGroup,
  Intent,
  Tab,
  Tabs,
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
  const [savingName, setSavingName] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [logoutDevices, setLogoutDevices] = useState(true);
  const [changingPwd, setChangingPwd] = useState(false);

  const [feedback, setFeedback] = useState(null); // { intent, text }
  const fileRef = useRef(null);

  const cleanBase = (baseUrl || '').replace(/\/$/, '');
  const initial = (profile?.displayname || me?.userId || '?').replace(/^@/, '').charAt(0).toUpperCase();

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
      setFeedback({ intent: Intent.SUCCESS, text: '头像上传并保存成功' });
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
        text: logoutDevices ? '密码修改成功，其他已登录设备已下线' : '密码修改成功'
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
      title="个人信息与账号安全"
      icon="user"
      style={{ width: '480px', maxWidth: '94vw' }}
    >
      <DialogBody>
        {feedback && (
          <Callout intent={feedback.intent} style={{ marginBottom: '12px' }}>
            {feedback.text}
          </Callout>
        )}

        <Tabs
          id="profile-modal-tabs"
          selectedTabId={activeTab}
          onChange={(tabId) => {
            setActiveTab(tabId);
            setFeedback(null);
          }}
        >
          <Tab
            id="info"
            title="个人资料与头像"
            panel={
              <div style={{ paddingTop: '10px' }}>
                <div className="wc-profile-header-edit">
                  <div className="wc-profile-avatar-lg">
                    {avatarObjectUrl ? (
                      <img src={avatarObjectUrl} alt="avatar" />
                    ) : (
                      <span>{initial}</span>
                    )}
                  </div>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '15px', marginBottom: '4px' }}>
                      {profile?.displayname || me?.userId}
                    </div>
                    <div style={{ fontSize: '12px', color: '#6b7280', marginBottom: '8px' }}>
                      {me?.userId} · <Tag minimal>{me?.deviceId}</Tag>
                    </div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/*"
                      style={{ display: 'none' }}
                      onChange={handleAvatarFileChange}
                    />
                    <Button
                      small
                      icon="upload"
                      intent={Intent.PRIMARY}
                      loading={uploadingAvatar}
                      text="上传新头像"
                      onClick={() => fileRef.current?.click()}
                    />
                  </div>
                </div>

                <form onSubmit={handleSaveDisplayName}>
                  <FormGroup label="显示昵称" labelFor="profile-displayname">
                    <InputGroup
                      id="profile-displayname"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="请输入显示昵称"
                    />
                  </FormGroup>
                  <Button
                    type="submit"
                    intent={Intent.PRIMARY}
                    loading={savingName}
                    text="保存昵称"
                  />
                </form>
              </div>
            }
          />

          <Tab
            id="password"
            title="修改密码"
            panel={
              <form onSubmit={handleChangePassword} style={{ paddingTop: '10px' }}>
                <FormGroup label="当前密码" labelFor="pwd-old">
                  <InputGroup
                    id="pwd-old"
                    type="password"
                    value={oldPassword}
                    onChange={(e) => setOldPassword(e.target.value)}
                    placeholder="输入当前登录密码"
                    required
                  />
                </FormGroup>
                <FormGroup label="新密码" labelFor="pwd-new" helperText="至少 8 位字符">
                  <InputGroup
                    id="pwd-new"
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="输入新密码"
                    required
                  />
                </FormGroup>
                <FormGroup label="确认新密码" labelFor="pwd-confirm">
                  <InputGroup
                    id="pwd-confirm"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="再次输入新密码"
                    required
                  />
                </FormGroup>
                <Checkbox
                  checked={logoutDevices}
                  onChange={(e) => setLogoutDevices(e.target.checked)}
                  label="修改密码后注销其他已登录设备"
                />
                <Button
                  type="submit"
                  intent={Intent.PRIMARY}
                  loading={changingPwd}
                  text="确认修改密码"
                />
              </form>
            }
          />
        </Tabs>
      </DialogBody>
      <DialogFooter actions={<Button text="关闭" onClick={onClose} />} />
    </Dialog>
  );
}
