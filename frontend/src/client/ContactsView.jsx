import React, { useState, useMemo } from 'react';
import { GroupedVirtuoso } from 'react-virtuoso';
import { Button, Card, Elevation, InputGroup, Intent, NonIdealState, Tag } from '@blueprintjs/core';
import { useResizable } from './useResizable.js';
import UserAvatar from './UserAvatar.jsx';

export default function ContactsView({
  directory,
  baseUrl,
  accessToken,
  onStartDM,
  onOpenCreateGroup
}) {
  const [search, setSearch] = useState('');
  const [selectedUser, setSelectedUser] = useState(null);
  const { size: paneWidth, onMouseDown: onResizeMouseDown } = useResizable({
    storageKey: 'wc_contacts_list_width',
    defaultSize: 280,
    min: 220,
    max: 440,
    direction: 'right'
  });

  const { groups, groupCounts, flatUsers } = useMemo(() => {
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

    const groupNames = [];
    const counts = [];
    const users = [];
    for (const [dept, list] of map.entries()) {
      groupNames.push(dept);
      counts.push(list.length);
      users.push(...list);
    }
    return { groups: groupNames, groupCounts: counts, flatUsers: users };
  }, [directory, search]);

  return (
    <div className={`wc-contacts-layout ${selectedUser ? 'mobile-has-selection' : ''}`}>
      <aside className="wc-list-pane" style={{ width: `${paneWidth}px` }}>
        <div className="wc-resize-handle-right" onMouseDown={onResizeMouseDown} title="拖拽调整宽度" />
        <div className="wc-list-header">
          <InputGroup
            leftIcon="search"
            placeholder="搜索同事 / 部门 / 账号..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            fill
            rightElement={
              search ? <Button variant="minimal" icon="cross" onClick={() => setSearch('')} /> : undefined
            }
          />
          <Button
            icon="plus"
            intent={Intent.PRIMARY}
            onClick={onOpenCreateGroup}
            title="发起群聊"
          />
        </div>

        <div className="wc-contacts-virtuoso-wrap">
          {flatUsers.length === 0 ? (
            <div style={{ paddingTop: '48px' }}>
              <NonIdealState icon="people" title="暂无匹配联系人" />
            </div>
          ) : (
            <GroupedVirtuoso
              style={{ height: '100%', width: '100%' }}
              groupCounts={groupCounts}
              groupContent={(groupIndex) => (
                <div className="wc-dept-title wc-dept-sticky">
                  <span>{groups[groupIndex]}</span>
                  <Tag minimal round>{groupCounts[groupIndex]}</Tag>
                </div>
              )}
              itemContent={(index) => {
                const u = flatUsers[index];
                if (!u) return null;
                const name = u.display_name || u.user_id;
                return (
                  <div
                    className={`wc-contact-row ${selectedUser?.user_id === u.user_id ? 'active' : ''}`}
                    onClick={() => setSelectedUser(u)}
                  >
                    <UserAvatar
                      userId={u.user_id}
                      displayName={name}
                      mxcUrl={u.avatar_url}
                      baseUrl={baseUrl}
                      accessToken={accessToken}
                      size={34}
                    />
                    <div className="wc-contact-meta">
                      <div className="wc-contact-name">{name}</div>
                      <div className="wc-contact-id">{u.user_id}</div>
                    </div>
                  </div>
                );
              }}
            />
          )}
        </div>
      </aside>

      <main className="wc-contact-detail">
        {selectedUser ? (
          <Card elevation={Elevation.TWO} className="wc-profile-card">
            <div className="wc-mobile-contact-back">
              <Button
                size="small"
                variant="minimal"
                icon="chevron-left"
                text="返回通讯录"
                onClick={() => setSelectedUser(null)}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '14px' }}>
              <UserAvatar
                userId={selectedUser.user_id}
                displayName={selectedUser.display_name || selectedUser.user_id}
                mxcUrl={selectedUser.avatar_url}
                baseUrl={baseUrl}
                accessToken={accessToken}
                size={68}
              />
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
                size="large"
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
