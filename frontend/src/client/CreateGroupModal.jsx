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

const getKey = (u) => u.user_id;
const getLabel = (u) => u.display_name || u.user_id;
const getGroup = (u) => (u.department && u.department.trim() ? u.department.trim() : '未分配部门');
const getSearchText = (u) => u.user_id || '';

export default function CreateGroupModal({ directory, onClose, onConfirm }) {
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
      title="发起端到端加密群聊"
      icon="people"
      style={{ width: '520px', maxWidth: '92vw' }}
    >
      <form onSubmit={handleSubmit}>
        <DialogBody>
          <FormGroup label="群名称" labelFor="group-name-input">
            <InputGroup
              id="group-name-input"
              placeholder="例如：研发安全讨论组"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              autoFocus
              required
            />
          </FormGroup>

          <FormGroup label={`选择群成员（已选 ${selectedIds.size} 人）`}>
            <VirtualSelect
              multi
              items={directory}
              getKey={getKey}
              getLabel={getLabel}
              getGroup={getGroup}
              getSearchText={getSearchText}
              selectedKeys={selectedIds}
              onChange={setSelectedIds}
              placeholder="搜索姓名 / 部门 / 账号..."
              emptyText="暂无匹配联系人"
              leftIcon="user"
              renderItem={(u, { selected, toggle }) => (
                <div className="vms-row">
                  <Checkbox
                    checked={selected}
                    onChange={toggle}
                    style={{ marginBottom: 0, flex: 1 }}
                    label={getLabel(u)}
                  />
                  <Tag className="vms-row-meta" minimal style={{ cursor: 'pointer' }} onClick={toggle}>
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
              <Button text="取消" onClick={onClose} />
              <Button
                type="submit"
                intent={Intent.PRIMARY}
                loading={busy}
                disabled={!groupName.trim()}
                text="创建加密群聊"
              />
            </>
          }
        />
      </form>
    </Dialog>
  );
}
