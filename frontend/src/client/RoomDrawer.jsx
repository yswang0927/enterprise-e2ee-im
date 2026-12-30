import React, { useState } from 'react';
import { Button, Callout, Divider, Intent, Switch, Tag } from '@blueprintjs/core';
import { useResizable } from './useResizable.js';
import VirtualSelect from './VirtualSelect.jsx';
import { useL10n } from '../l10n';

const getKey = (u) => u.user_id;
const getLabel = (u) => u.display_name || u.user_id;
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
  const { t } = useL10n();
  const getGroup = (u) => (u.department && u.department.trim() ? u.department.trim() : t('Unassigned'));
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
      setActionError(err?.message || t('Failed to invite member'));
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
      setActionError(err?.message || t('Failed to remove member (insufficient permission)'));
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <aside className="wc-drawer" style={{ width: `${drawerWidth}px` }}>
      <div className="wc-resize-handle-left" onMouseDown={onResizeMouseDown} title={t('Drag to resize')} />
      <div className="sec-head">
        <span>{t('Room Details')}</span>
        <Button size="small" variant="minimal" icon="cross" onClick={onClose} />
      </div>

      <div className="wc-drawer-sec">
        <div className="wc-drawer-label">{t('Room Name')}</div>
        <div className="wc-drawer-val">{room.name || room.roomId}</div>
        <div className="wc-drawer-sub">{room.roomId}</div>
      </div>

      <div className="wc-drawer-sec">
        <Switch
          label={t('Pin conversation')}
          checked={isPinned}
          onChange={onTogglePin}
          style={{ marginBottom: '6px' }}
        />
        <Switch
          label={t('Mute notifications')}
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
          <div className="wc-drawer-label">{t('Invite New Member')}</div>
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
                placeholder={t('Select a colleague...')}
                emptyText={t('No invitable colleagues')}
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
              text={t('Invite')}
              loading={busyAction}
              disabled={inviteTargets.size === 0}
              onClick={handleInvite}
            />
          </div>
        </div>
      )}

      <Divider style={{ margin: 0 }} />
      <div className="wc-drawer-label" style={{ padding: '10px 14px 4px' }}>
        {t('Group Members ({count})', { count: members.length })}{!canKick && t(' · Only owner/admins can remove members')}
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
                  {isMe && <Tag minimal intent={Intent.PRIMARY}>{t('Me')}</Tag>}
                  {targetPl >= 100 && <Tag minimal intent={Intent.WARNING}>{t('Owner')}</Tag>}
                  {targetPl >= 50 && targetPl < 100 && <Tag minimal intent={Intent.SUCCESS}>{t('Admin')}</Tag>}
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
                  text={t('Remove')}
                  disabled={busyAction}
                  onClick={() => handleKick(m.userId)}
                  title={t('Remove member and rotate Megolm key')}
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
            text={t('Leave conversation')}
            disabled={busyAction}
            onClick={async () => {
              setActionError('');
              setBusyAction(true);
              try {
                await onLeaveRoom(room.roomId);
              } catch (err) {
                setActionError(err?.message || t('Failed to leave'));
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
