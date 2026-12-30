import React from 'react';
import { Button, Dialog, DialogBody, DialogFooter } from '@blueprintjs/core';
import { useL10n } from '../l10n';

export default function SettingsModal({
  logs,
  onClearLogs,
  onClose
}) {
  const { t } = useL10n();
  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={t('Diagnostic Logs')}
      icon="console"
      style={{ width: '660px', maxWidth: '94vw' }}
    >
      <DialogBody>
        <div style={{marginBottom: '10px'}}>
          <span style={{marginRight: '10px'}}>{t('Live protocol and E2EE logs')}</span>
          <Button size="small" text={t('Clear')} onClick={onClearLogs} />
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
      <DialogFooter actions={<Button text={t('Close')} onClick={onClose} />} />
    </Dialog>
  );
}
