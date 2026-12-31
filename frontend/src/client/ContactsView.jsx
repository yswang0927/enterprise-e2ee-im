import React, { useState, useMemo } from 'react';
import { GroupedVirtuoso } from 'react-virtuoso';
import { Button, Card, Elevation, InputGroup, Intent, NonIdealState, NonIdealStateIconSize, Tag } from '@blueprintjs/core';
import { useResizable } from './useResizable.js';
import UserAvatar from './UserAvatar.jsx';
import { useL10n } from '../l10n';

export default function ContactsView({
  directory,
  baseUrl,
  accessToken,
  onStartDM,
  onOpenCreateGroup
}) {
  const { t } = useL10n();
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
      const dept = u.department && u.department.trim() ? u.department.trim() : 'Unassigned';
      if (!map.has(dept)) map.set(dept, []);
      map.get(dept).push(u);
    }

    const groupNames = [];
    const counts = [];
    const users = [];
    for (const [dept, list] of map.entries()) {
      groupNames.push(dept === 'Unassigned' ? t('Unassigned') : dept);
      counts.push(list.length);
      users.push(...list);
    }
    return { groups: groupNames, groupCounts: counts, flatUsers: users };
  }, [directory, search, t]);

  return (
    <div className={`wc-contacts-layout ${selectedUser ? 'mobile-has-selection' : ''}`}>
      <aside className="wc-list-pane" style={{ width: `${paneWidth}px` }}>
        <div className="wc-resize-handle-right" onMouseDown={onResizeMouseDown} title={t('Drag to resize')} />
        <div className="wc-list-header">
          <InputGroup
            leftIcon="search"
            placeholder={t('Search colleagues / department / account...')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            fill
            rightElement={
              search ? <Button variant="minimal" icon="cross" onClick={() => setSearch('')} /> : undefined
            }
          />
          <Button
            icon="new-comment"
            intent={Intent.PRIMARY}
            onClick={onOpenCreateGroup}
            title={t('Start Group Chat')}
          />
        </div>

        <div className="wc-contacts-virtuoso-wrap">
          {flatUsers.length === 0 ? (
            <div style={{ paddingTop: '48px' }}>
              <NonIdealState icon="people" iconSize={NonIdealStateIconSize.SMALL} title={t('No matching contacts')} />
            </div>
          ) : (
            <GroupedVirtuoso
              style={{ height: '100%', width: '100%' }}
              groupCounts={groupCounts}
              groupContent={(groupIndex) => (
                <div className="wc-dept-title wc-dept-sticky">
                  <span>{groups[groupIndex]}</span>
                  <Tag minimal={true} round>{groupCounts[groupIndex]}</Tag>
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
                text={t('Back to Contacts')}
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
              <Tag icon="office" minimal={true} intent={Intent.PRIMARY}>
                {selectedUser.department || t('Unassigned')}
              </Tag>
            </div>
            <div className="wc-profile-actions">
              <Button
                fill
                size="large"
                intent={Intent.PRIMARY}
                icon="chat"
                text={t('Send Message (E2E Encrypted DM)')}
                onClick={() => onStartDM(selectedUser)}
              />
            </div>
          </Card>
        ) : (
          <NonIdealState
            icon="people"
            title={t('Company Directory')}
            description={t('Select a colleague by department to view profile or start an end-to-end encrypted DM')}
          />
        )}
      </main>
    </div>
  );
}
