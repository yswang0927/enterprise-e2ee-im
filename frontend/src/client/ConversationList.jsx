import React, { useState, useMemo } from 'react';
import { Button, Callout, Icon, InputGroup, Intent, NonIdealState, Tag } from '@blueprintjs/core';
import { useResizable } from './useResizable.js';

function formatTimeShort(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export default function ConversationList({
  client,
  rooms,
  invites,
  currentRoomId,
  unreadMap,
  pinnedRoomIds,
  mutedRoomIds,
  drafts,
  onOpenRoom,
  onAcceptInvite,
  onOpenCreateGroup
}) {
  const [search, setSearch] = useState('');
  const { size: paneWidth, onMouseDown: onResizeMouseDown } = useResizable({
    storageKey: 'wc_conv_list_width',
    defaultSize: 280,
    min: 220,
    max: 440,
    direction: 'right'
  });

  const sortedRooms = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rooms.filter((r) => {
      if (!q) return true;
      const name = (r.name || r.roomId || '').toLowerCase();
      return name.includes(q);
    });

    return [...list].sort((a, b) => {
      const aPinned = pinnedRoomIds.has(a.roomId) ? 1 : 0;
      const bPinned = pinnedRoomIds.has(b.roomId) ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;

      const aTs = a.getLastActiveTimestamp?.() || 0;
      const bTs = b.getLastActiveTimestamp?.() || 0;
      return bTs - aTs;
    });
  }, [rooms, search, pinnedRoomIds]);

  const getLastPreview = (room) => {
    const draft = drafts?.[room.roomId];
    if (draft && draft.trim()) {
      return { isDraft: true, text: draft.trim(), ts: null };
    }
    const timeline = room.getLiveTimeline?.()?.getEvents?.() || [];
    for (let i = timeline.length - 1; i >= 0; i--) {
      const ev = timeline[i];
      const t = ev.getType();
      if (t === 'm.room.message' || t === 'm.room.encrypted') {
        const ts = ev.getTs?.() || null;
        if (ev.isRedacted?.()) return { isDraft: false, text: '[消息已撤回]', ts };
        if (ev.isDecryptionFailure?.()) return { isDraft: false, text: '[等待解密]', ts };
        const c = ev.getContent?.() || {};
        if (c.msgtype === 'm.image') return { isDraft: false, text: '[图片]', ts };
        if (c.msgtype === 'm.file') return { isDraft: false, text: `[文件] ${c.body || ''}`, ts };
        if (c.body) return { isDraft: false, text: c.body, ts };
        return { isDraft: false, text: t === 'm.room.encrypted' ? '[加密消息]' : '', ts };
      }
    }
    return { isDraft: false, text: '暂无消息', ts: room.getLastActiveTimestamp?.() || null };
  };

  return (
    <aside className="wc-list-pane" style={{ width: `${paneWidth}px` }}>
      <div className="wc-resize-handle-right" onMouseDown={onResizeMouseDown} title="拖拽调整宽度" />
      <div className="wc-list-header">
        <InputGroup
          leftIcon="search"
          placeholder="搜索会话..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          fill
          rightElement={
            search ? (
              <Button variant="minimal" icon="cross" onClick={() => setSearch('')} />
            ) : undefined
          }
        />
        <Button
          icon="plus"
          intent={Intent.PRIMARY}
          onClick={onOpenCreateGroup}
          title="发起端到端加密群聊"
        />
      </div>

      {invites.length > 0 && (
        <Callout intent={Intent.PRIMARY} icon="envelope" className="wc-invite-callout">
          <div className="wc-invite-title">待处理邀请 ({invites.length})</div>
          {invites.map((r) => (
            <div key={r.roomId} className="wc-invite-row">
              <span className="wc-invite-name">{r.name || r.roomId}</span>
              <Button
                size="small"
                intent={Intent.PRIMARY}
                text="加入"
                onClick={() => onAcceptInvite(r.roomId)}
              />
            </div>
          ))}
        </Callout>
      )}

      <div className="wc-conv-scroll">
        {sortedRooms.length === 0 ? (
          <div style={{ paddingTop: '48px' }}>
            <NonIdealState icon="chat" title="暂无匹配会话" />
          </div>
        ) : (
          sortedRooms.map((r) => {
            const encrypted = client?.isRoomEncrypted(r.roomId);
            const unread = unreadMap[r.roomId] || 0;
            const isPinned = pinnedRoomIds.has(r.roomId);
            const isMuted = mutedRoomIds.has(r.roomId);
            const preview = getLastPreview(r);
            const title = r.name || r.roomId;
            const avatarChar = title.replace(/^[@!]/, '').charAt(0).toUpperCase();

            return (
              <div
                key={r.roomId}
                className={`wc-conv-item ${r.roomId === currentRoomId ? 'active' : ''} ${isPinned ? 'pinned' : ''}`}
                onClick={() => onOpenRoom(r.roomId)}
              >
                <div className="wc-conv-avatar">
                  {avatarChar}
                  {encrypted && (
                    <span className="wc-conv-lock" title="端到端加密">
                      <Icon icon="lock" size={10} intent={Intent.SUCCESS} />
                    </span>
                  )}
                </div>
                <div className="wc-conv-body">
                  <div className="wc-conv-top">
                    <span className="wc-conv-name">{title}</span>
                    <span className="wc-conv-time">{formatTimeShort(preview.ts)}</span>
                  </div>
                  <div className="wc-conv-bottom">
                    <span className="wc-conv-preview">
                      {preview.isDraft ? <em className="wc-draft-tag">[草稿] </em> : null}
                      {preview.text}
                    </span>
                    <span className="wc-conv-flags">
                      {isPinned && <Icon icon="pin" size={11} intent={Intent.PRIMARY} title="已置顶" />}
                      {isMuted && <Icon icon="notifications-snooze" size={11} title="已免打扰" />}
                      {unread > 0 && (
                        <Tag round minimal={isMuted} intent={isMuted ? Intent.NONE : Intent.DANGER}>
                          {unread > 99 ? '99+' : unread}
                        </Tag>
                      )}
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
