import React, { useState, useMemo } from 'react';
import { Button, Card, Elevation, InputGroup, Intent, NonIdealState, Tag } from '@blueprintjs/core';

export default function ContactsView({
  directory,
  onStartDM,
  onOpenCreateGroup
}) {
  const [search, setSearch] = useState('');
  const [selectedUser, setSelectedUser] = useState(null);

  const grouped = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = directory.filter((u) => {
      if (!q) return true;
      return (
        (u.display_name || '').toLowerCase().includes(q) ||
        (u.user_id || '').toLowerCase().includes(q) ||
        (u.department || '').toLowerCase().includes(q)
      );
    });

    const map = new Map();
    for (const u of filtered) {
      const dept = u.department && u.department.trim() ? u.department.trim() : '未分配部门';
      if (!map.has(dept)) map.set(dept, []);
      map.get(dept).push(u);
    }
    return Array.from(map.entries());
  }, [directory, search]);

  return (
    <div className="wc-contacts-layout">
      <aside className="wc-list-pane">
        <div className="wc-list-header">
          <InputGroup
            leftIcon="search"
            placeholder="搜索同事 / 部门 / 账号..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            fill
            small
            rightElement={
              search ? <Button minimal icon="cross" onClick={() => setSearch('')} /> : undefined
            }
          />
          <Button
            icon="plus"
            intent={Intent.PRIMARY}
            small
            onClick={onOpenCreateGroup}
            title="发起群聊"
          />
        </div>

        <div className="wc-conv-scroll">
          {grouped.length === 0 ? (
            <div style={{ paddingTop: '48px' }}>
              <NonIdealState icon="people" title="暂无匹配联系人" />
            </div>
          ) : (
            grouped.map(([dept, users]) => (
              <div key={dept} className="wc-dept-group">
                <div className="wc-dept-title">
                  <span>{dept}</span>
                  <Tag minimal round>{users.length}</Tag>
                </div>
                {users.map((u) => {
                  const name = u.display_name || u.user_id;
                  const ch = name.replace(/^@/, '').charAt(0).toUpperCase();
                  return (
                    <div
                      key={u.user_id}
                      className={`wc-contact-row ${selectedUser?.user_id === u.user_id ? 'active' : ''}`}
                      onClick={() => setSelectedUser(u)}
                    >
                      <div className="wc-contact-avatar">{ch}</div>
                      <div className="wc-contact-meta">
                        <div className="wc-contact-name">{name}</div>
                        <div className="wc-contact-id">{u.user_id}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </aside>

      <main className="wc-contact-detail">
        {selectedUser ? (
          <Card elevation={Elevation.TWO} className="wc-profile-card">
            <div className="wc-profile-avatar">
              {(selectedUser.display_name || selectedUser.user_id).replace(/^@/, '').charAt(0).toUpperCase()}
            </div>
            <h3>{selectedUser.display_name || selectedUser.user_id}</h3>
            <div className="wc-profile-id">{selectedUser.user_id}</div>
            <div className="wc-profile-dept">
              <Tag icon="office" minimal intent={Intent.PRIMARY}>
                {selectedUser.department || '未分配部门'}
              </Tag>
            </div>
            <div className="wc-profile-actions">
              <Button
                fill
                large
                intent={Intent.PRIMARY}
                icon="chat"
                text="发消息（端到端加密单聊）"
                onClick={() => onStartDM(selectedUser)}
              />
            </div>
          </Card>
        ) : (
          <NonIdealState
            icon="person"
            title="企业通讯录"
            description="从左侧按部门选择同事查看资料或发起端到端加密单聊"
          />
        )}
      </main>
    </div>
  );
}
