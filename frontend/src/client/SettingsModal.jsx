import React from 'react';
import { Button, Callout, Card, Dialog, DialogBody, DialogFooter, Intent, Switch, Tag } from '@blueprintjs/core';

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
            <Switch
              checked={notificationsEnabled}
              onChange={(e) => onToggleNotifications(e.target.checked)}
              style={{ marginBottom: 0 }}
            />
          </div>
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
