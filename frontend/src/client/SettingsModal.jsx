import React, { useState } from 'react';
import { Button, Callout, Card, Dialog, DialogBody, DialogFooter, Intent, Switch, Tag } from '@blueprintjs/core';
import {
  getNotificationPermission,
  isDesktop,
  requestNotificationPermission,
  showDesktopNotification
} from '../platform/bridge.js';

export default function SettingsModal({
  me,
  baseUrl,
  syncState,
  backupVersion,
  backupBusy,
  notificationsEnabled,
  logs,
  onToggleNotifications,
  onSetupKeyBackup,
  onOpenRestoreKey,
  onClearLogs,
  onClose
}) {
  const [perm, setPerm] = useState(() => getNotificationPermission());
  const [testHint, setTestHint] = useState('');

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

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title="安全设置与诊断日志"
      icon="shield"
      style={{ width: '660px', maxWidth: '94vw' }}
    >
      <DialogBody>
        <Card style={{ padding: '12px', marginBottom: '12px' }}>
          <div className="wc-settings-kv">
            <span>当前账号</span>
            <strong>{me?.userId}</strong>
          </div>
          <div className="wc-settings-kv">
            <span>设备 ID</span>
            <Tag minimal>{me?.deviceId}</Tag>
          </div>
          <div className="wc-settings-kv">
            <span>服务器</span>
            <span>{baseUrl}</span>
          </div>
          <div className="wc-settings-kv">
            <span>同步状态</span>
            <Tag minimal intent={syncState === 'SYNCING' || syncState === 'PREPARED' ? Intent.SUCCESS : Intent.NONE}>
              {syncState}
            </Tag>
          </div>
          <div className="wc-settings-kv" style={{ marginTop: '6px', paddingTop: '6px', borderTop: '1px solid #e5e7eb' }}>
            <span>系统通知提醒（新消息弹窗与任务栏提示）</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {!isDesktop() && (
                <Button
                  small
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
          {testHint && (
            <div style={{ fontSize: '12px', color: '#4b5563', marginTop: '6px' }}>
              {testHint}
            </div>
          )}
        </Card>

        <Callout
          intent={backupVersion ? Intent.SUCCESS : Intent.WARNING}
          icon={backupVersion ? 'endorsed' : 'warning-sign'}
          style={{ marginBottom: '12px' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <span>
              {backupVersion ? `服务端密钥备份已开启 (v${backupVersion})` : '未开启服务端密钥备份'}
            </span>
            <div style={{ display: 'flex', gap: '6px' }}>
              <Button
                small
                intent={Intent.PRIMARY}
                loading={backupBusy}
                text={backupVersion ? '重置备份' : '开启备份'}
                onClick={onSetupKeyBackup}
              />
              <Button
                small
                icon="key"
                disabled={backupBusy}
                text="恢复密钥"
                onClick={onOpenRestoreKey}
              />
            </div>
          </div>
        </Callout>

        <div className="sec-head" style={{ borderRadius: '6px 6px 0 0' }}>
          <span>matrix-js-sdk 实时协议与 E2EE 日志</span>
          <Button small minimal text="清空" onClick={onClearLogs} />
        </div>
        <div className="log-scroll wc-settings-logs">
          {logs.map((l) => (
            <div key={l.id} className="log-row">
              <span className="log-t">[{l.time}]</span>{' '}
              <span className={`log-${l.level}`}>{l.msg}</span>
            </div>
          ))}
        </div>
      </DialogBody>
      <DialogFooter
        actions={<Button text="关闭" onClick={onClose} />}
      />
    </Dialog>
  );
}
