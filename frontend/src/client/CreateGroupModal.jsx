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

export default function CreateGroupModal({ directory, onClose, onConfirm }) {
  const [groupName, setGroupName] = useState('');
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  const toggleUser = (userId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const filtered = directory.filter((u) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      (u.display_name || '').toLowerCase().includes(q) ||
      (u.user_id || '').toLowerCase().includes(q) ||
      (u.department || '').toLowerCase().includes(q)
    );
  });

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
      style={{ width: '460px', maxWidth: '92vw' }}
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
            <InputGroup
              leftIcon="search"
              placeholder="搜索姓名 / 部门..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ marginBottom: '8px' }}
            />
            <div className="wc-member-picker">
              {filtered.map((u) => (
                <div key={u.user_id} className="wc-picker-row" onClick={() => toggleUser(u.user_id)}>
                  <Checkbox
                    checked={selectedIds.has(u.user_id)}
                    onChange={() => {}}
                    style={{ marginBottom: 0, flex: 1 }}
                    label={u.display_name || u.user_id}
                  />
                  <Tag minimal>{u.department || '未分配'}</Tag>
                </div>
              ))}
            </div>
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
