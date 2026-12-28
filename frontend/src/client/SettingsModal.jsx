import React from 'react';
import { Button, Dialog, DialogBody, DialogFooter } from '@blueprintjs/core';

export default function SettingsModal({
  logs,
  onClearLogs,
  onClose
}) {
  return (
    <Dialog
      isOpen
      onClose={onClose}
      title="诊断日志"
      icon="console"
      style={{ width: '660px', maxWidth: '94vw' }}
    >
      <DialogBody>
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
