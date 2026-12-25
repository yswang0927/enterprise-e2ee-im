import React, { useState } from 'react';
import { Button, Divider, HTMLSelect, Intent, Switch, Tag } from '@blueprintjs/core';

export default function RoomDrawer({
  room,
  me,
  directory,
  isPinned,
  isMuted,
  onTogglePin,
  onToggleMute,
  onInviteUser,
  onKickUser,
  onClose
}) {
  const [inviteTarget, setInviteTarget] = useState('');

  if (!room) return null;

  const members = room.getJoinedMembers?.() || [];
  const memberIds = new Set(members.map((m) => m.userId));
  const invitableUsers = directory.filter((u) => !memberIds.has(u.user_id));
  const dirMap = new Map(directory.map((u) => [u.user_id, u]));

  const handleInvite = async () => {
    if (!inviteTarget) return;
    await onInviteUser(inviteTarget);
    setInviteTarget('');
  };

  return (
    <aside className="wc-drawer">
      <div className="sec-head">
        <span>会话详情</span>
        <Button small minimal icon="cross" onClick={onClose} />
      </div>

      <div className="wc-drawer-sec">
        <div className="wc-drawer-label">会话名称</div>
        <div className="wc-drawer-val">{room.name || room.roomId}</div>
        <div className="wc-drawer-sub">{room.roomId}</div>
      </div>

      <div className="wc-drawer-sec">
        <Switch
          label="置顶会话"
          checked={isPinned}
          onChange={onTogglePin}
          style={{ marginBottom: '6px' }}
        />
        <Switch
          label="消息免打扰"
          checked={isMuted}
          onChange={onToggleMute}
          style={{ marginBottom: 0 }}
        />
      </div>

      <div className="wc-drawer-sec">
        <div className="wc-drawer-label">邀请新成员</div>
        <div className="wc-invite-picker">
          <HTMLSelect
            fill
            value={inviteTarget}
            onChange={(e) => setInviteTarget(e.target.value)}
            options={[
              { value: '', label: '选择同事...' },
              ...invitableUsers.map((u) => ({
                value: u.user_id,
                label: `${u.display_name || u.user_id} (${u.department || '未分配'})`
              }))
            ]}
          />
          <Button
            small
            intent={Intent.PRIMARY}
            text="邀请"
            disabled={!inviteTarget}
            onClick={handleInvite}
          />
        </div>
      </div>

      <Divider style={{ margin: 0 }} />
      <div className="wc-drawer-label" style={{ padding: '10px 14px 4px' }}>
        群成员 ({members.length})
      </div>
      <div className="wc-drawer-members">
        {members.map((m) => {
          const profile = dirMap.get(m.userId);
          const isMe = m.userId === me?.userId;
          return (
            <div key={m.userId} className="wc-drawer-member-row">
              <div>
                <div className="wc-member-name">
                  {m.name || m.userId} {isMe && <Tag minimal intent={Intent.PRIMARY}>我</Tag>}
                </div>
                <div className="wc-member-sub">
                  {profile?.department || m.userId}
                </div>
              </div>
              {!isMe && (
                <Button
                  small
                  minimal
                  intent={Intent.DANGER}
                  text="移出"
                  onClick={() => onKickUser(m.userId)}
                  title="移出成员并轮换 Megolm 密钥"
                />
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
