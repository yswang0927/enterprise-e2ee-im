import React, { useState } from 'react';
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  FormGroup,
  InputGroup,
  Intent,
  Tag
} from '@blueprintjs/core';
import VirtualSelect from './VirtualSelect.jsx';
import { useL10n } from '../l10n';

const getKey = (u) => u.user_id;
const getLabel = (u) => u.display_name || u.user_id;
const getSearchText = (u) => u.user_id || '';

export default function CreateGroupModal({ directory, onClose, onConfirm }) {
  const { t } = useL10n();
  const getGroup = (u) => (u.department && u.department.trim() ? u.department.trim() : t('Unassigned'));
  const [groupName, setGroupName] = useState('');
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!groupName.trim()) return;
    setBusy(true);
    try {
      await onConfirm(groupName.trim(), Array.from(selectedIds));
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={t('Start End-to-End Encrypted Group Chat')}
      icon="people"
      style={{ width: '520px', maxWidth: '92vw' }}
    >
      <form onSubmit={handleSubmit}>
        <DialogBody>
          <FormGroup label={t('Group Name')} labelFor="group-name-input">
            <InputGroup
              id="group-name-input"
              placeholder={t('e.g. Security R&D Discussion')}
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              autoFocus
              required
            />
          </FormGroup>

          <FormGroup label={t('Select group members ({count} selected)', { count: selectedIds.size })}>
            <VirtualSelect
              multi
              items={directory}
              getKey={getKey}
              getLabel={getLabel}
              getGroup={getGroup}
              getSearchText={getSearchText}
              selectedKeys={selectedIds}
              onChange={setSelectedIds}
              placeholder={t('Search name / department / account...')}
              emptyText={t('No matching contacts')}
              leftIcon="user"
              renderItem={(u, { selected, toggle }) => (
                <div className="vms-row">
                  <Checkbox
                    checked={selected}
                    onChange={toggle}
                    style={{ marginBottom: 0, flex: 1 }}
                    label={getLabel(u)}
                  />
                  <Tag className="vms-row-meta" minimal={true} style={{ cursor: 'pointer' }} onClick={toggle}>
                    {getGroup(u)}
                  </Tag>
                </div>
              )}
            />
          </FormGroup>
        </DialogBody>
        <DialogFooter
          actions={
            <>
              <Button text={t('Cancel')} onClick={onClose} />
              <Button
                type="submit"
                intent={Intent.PRIMARY}
                loading={busy}
                disabled={!groupName.trim()}
                text={t('Create Encrypted Group')}
              />
            </>
          }
        />
      </form>
    </Dialog>
  );
}
