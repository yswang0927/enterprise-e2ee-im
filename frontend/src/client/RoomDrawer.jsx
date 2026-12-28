import React, { useState } from 'react';
import { Button, Callout, Divider, Intent, Switch, Tag } from '@blueprintjs/core';
import { useResizable } from './useResizable.js';
import VirtualSelect from './VirtualSelect.jsx';

const getKey = (u) => u.user_id;
const getLabel = (u) => u.display_name || u.user_id;
const getGroup = (u) => (u.department && u.department.trim() ? u.department.trim() : '未分配部门');
const getSearchText = (u) => u.user_id || '';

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
  onLeaveRoom,
  onClose
}) {
  const [inviteTargets, setInviteTargets] = useState(() => new Set());
  const [busyAction, setBusyAction] = useState(false);
  const [actionError, setActionError] = useState('');
  const { size: drawerWidth, onMouseDown: onResizeMouseDown } = useResizable({
    storageKey: 'wc_room_drawer_width',
    defaultSize: 280,
    min: 240,
    max: 460,
    direction: 'left'
  });

  if (!room) return null;

  const members = room.getJoinedMembers?.() || [];
  const memberIds = new Set(members.map((m) => m.userId));
  const invitableUsers = directory.filter((u) => !memberIds.has(u.user_id));
  const dirMap = new Map(directory.map((u) => [u.user_id, u]));

  const plContent = room.currentState?.getStateEvents?.('m.room.power_levels', '')?.getContent?.() || {};
  const createCreator = room.currentState?.getStateEvents?.('m.room.create', '')?.getContent?.()?.creator;
  const usersDefault = Number(plContent.users_default ?? 0);
  const kickRequired = Number(plContent.kick ?? 50);
  const inviteRequired = Number(plContent.invite ?? 0);

  const getPowerLevel = (uid) => {
    if (plContent.users && uid in plContent.users) {
      return Number(plContent.users[uid]);
    }
    if (createCreator && createCreator === uid) {
      return 100;
    }
    return usersDefault;
  };

  const myPl = getPowerLevel(me?.userId);
  const canKick = myPl >= kickRequired;
  const canInvite = myPl >= inviteRequired;

  const handleInvite = async () => {
    const uid = Array.from(inviteTargets)[0];
    if (!uid) return;
    setActionError('');
    setBusyAction(true);
    try {
      await onInviteUser(uid);
      setInviteTargets(new Set());
    } catch (err) {
      setActionError(err?.message || '邀请成员失败');
    } finally {
      setBusyAction(false);
    }
  };

  const handleKick = async (userId) => {
    setActionError('');
    setBusyAction(true);
    try {
      await onKickUser(userId);
    } catch (err) {
      setActionError(err?.message || '移出成员失败（权限不足）');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <aside className="wc-drawer" style={{ width: `${drawerWidth}px` }}>
      <div className="wc-resize-handle-left" onMouseDown={onResizeMouseDown} title="拖拽调整宽度" />
      <div className="sec-head">
        <span>会话详情</span>
        <Button size="small" variant="minimal" icon="cross" onClick={onClose} />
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

      {actionError && (
        <Callout intent={Intent.DANGER} icon="error" style={{ borderRadius: 0 }}>
          {actionError}
        </Callout>
      )}

      {canInvite && (
        <div className="wc-drawer-sec">
          <div className="wc-drawer-label">邀请新成员</div>
          <div className="wc-invite-picker">
            <div style={{ flex: 1, minWidth: 0 }}>
              <VirtualSelect
                multi={false}
                items={invitableUsers}
                getKey={getKey}
                getLabel={getLabel}
                getGroup={getGroup}
                getSearchText={getSearchText}
                selectedKeys={inviteTargets}
                onChange={setInviteTargets}
                placeholder="选择同事..."
                emptyText="无可邀请同事"
                leftIcon="user"
                listHeight={300}
                renderItem={(u, { selected, toggle }) => (
                  <div className="vms-row">
                    <Button
                      size="small"
                      variant="minimal"
                      style={{ flex: 1, justifyContent: 'flex-start', fontWeight: selected ? 600 : 400 }}
                      icon={selected ? 'tick' : 'circle'}
                      intent={selected ? Intent.PRIMARY : Intent.NONE}
                      text={getLabel(u)}
                      onClick={toggle}
                    />
                    <Tag className="vms-row-meta" minimal style={{ cursor: 'pointer' }} onClick={toggle}>
                      {getGroup(u)}
                    </Tag>
                  </div>
                )}
              />
            </div>
            <Button
              intent={Intent.PRIMARY}
              text="邀请"
              loading={busyAction}
              disabled={inviteTargets.size === 0}
              onClick={handleInvite}
            />
          </div>
        </div>
      )}

      <Divider style={{ margin: 0 }} />
      <div className="wc-drawer-label" style={{ padding: '10px 14px 4px' }}>
        群成员 ({members.length}){!canKick && ' · 仅群主/管理员可移出成员'}
      </div>
      <div className="wc-drawer-members">
        {members.map((m) => {
          const profile = dirMap.get(m.userId);
          const isMe = m.userId === me?.userId;
          const targetPl = getPowerLevel(m.userId);
          const allowKickTarget = !isMe && canKick && myPl > targetPl;
          return (
            <div key={m.userId} className="wc-drawer-member-row">
              <div>
                <div className="wc-member-name">
                  {m.name || m.userId}{' '}
                  {isMe && <Tag minimal intent={Intent.PRIMARY}>我</Tag>}
                  {targetPl >= 100 && <Tag minimal intent={Intent.WARNING}>群主</Tag>}
                  {targetPl >= 50 && targetPl < 100 && <Tag minimal intent={Intent.SUCCESS}>管理员</Tag>}
                </div>
                <div className="wc-member-sub">
                  {profile?.department || m.userId}
                </div>
              </div>
              {allowKickTarget && (
                <Button
                  size="small"
                  variant="minimal"
                  intent={Intent.DANGER}
                  text="移出"
                  disabled={busyAction}
                  onClick={() => handleKick(m.userId)}
                  title="移出成员并轮换 Megolm 密钥"
                />
              )}
            </div>
          );
        })}
      </div>

      {onLeaveRoom && (
        <div className="wc-drawer-sec" style={{ borderTop: '1px solid #e5e7eb', borderBottom: 'none' }}>
          <Button
            fill
            variant="minimal"
            intent={Intent.DANGER}
            icon="log-out"
            text="退出该会话"
            disabled={busyAction}
            onClick={async () => {
              setActionError('');
              setBusyAction(true);
              try {
                await onLeaveRoom(room.roomId);
              } catch (err) {
                setActionError(err?.message || '退出失败');
              } finally {
                setBusyAction(false);
              }
            }}
          />
        </div>
      )}
    </aside>
  );
}
