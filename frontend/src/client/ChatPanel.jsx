import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { Virtuoso } from 'react-virtuoso';
import { Button, ButtonGroup, Callout, Icon, Intent, NonIdealState, PopoverNext, PopoverNextPlacement, Tag, TextArea, Divider } from '@blueprintjs/core';
import UserAvatar from './UserAvatar.jsx';
import EmojiPicker from './EmojiPicker.jsx';
import { useResizable } from './useResizable.js';
import { useIsMobile } from './useIsMobile.js';
import { useL10n } from '../l10n';

function formatFriendlyTime(ts, lang) {
  if (!ts) return '';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hm = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((todayStart - targetStart) / 86_400_000);

  if (diffDays === 0) return hm;
  if (diffDays === 1) return `${new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(-1, 'day')} ${hm}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${new Intl.DateTimeFormat(lang, { month: 'numeric', day: 'numeric' }).format(d)} ${hm}`;
  }
  return `${new Intl.DateTimeFormat(lang, { year: 'numeric', month: 'numeric', day: 'numeric' }).format(d)} ${hm}`;
}

function formatFullTime(ts, lang) {
  if (!ts) return '';
  try {
    return new Date(Number(ts)).toLocaleString(lang, { hour12: false });
  } catch (_) {
    return '';
  }
}

export default function ChatPanel({
  client,
  me,
  baseUrl,
  myProfile,
  avatarObjectUrl,
  directory,
  currentRoom,
  messages,
  outboxItems,
  redactedEventIds,
  editsByEventId,
  reactionsByEventId,
  eventById,
  fetchedReplyEvents,
  highlightedEventId,
  roomE2eeHint,
  replyingTo,
  editingEvent,
  inputText,
  uploading,
  fileInputRef,
  isPinned,
  isMuted,
  drawerOpen,
  quickReactions,
  formatFileSize,
  getReplyToEventId,
  stripReplyFallback,
  getEventPreview,
  renderMediaAttachment,
  onRegisterScrollToEvent,
  onLoadMoreHistory,
  onBackToList,
  onTogglePin,
  onToggleMute,
  onToggleDrawer,
  onSetReplyingTo,
  onStartEdit,
  onCancelEdit,
  onRedactMessage,
  onToggleReaction,
  onJumpToMessage,
  onFlushOutbox,
  onRemoveOutboxItem,
  onRefreshE2eeHint,
  onInputChange,
  onSendMessage,
  onFileSelected,
  onUploadFileDirect
}) {
  const { t, lang } = useL10n();
  const isMobile = useIsMobile();
  const [dragOver, setDragOver] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [mobilePlusOpen, setMobilePlusOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [voiceError, setVoiceError] = useState('');
  const { size: composerHeight, onMouseDown: onComposerResizeMouseDown } = useResizable({
    storageKey: 'wc_composer_height',
    defaultSize: 168,
    min: 120,
    max: 400,
    direction: 'top'
  });

  const textareaRef = useRef(null);
  const imageInputRef = useRef(null);
  const virtuosoRef = useRef(null);
  const loadingHistoryRef = useRef(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [firstItemIndex, setFirstItemIndex] = useState(1_000_000);
  const prevRoomIdRef = useRef(null);
  const prevFirstMsgKeyRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const recordChunksRef = useRef([]);
  const recordTimerRef = useRef(null);
  const cancelRecordRef = useRef(false);

  useEffect(() => {
    return () => {
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const insertEmoji = (emoji) => {
    const el = textareaRef.current;
    if (!el) {
      onInputChange(`${inputText || ''}${emoji}`);
      setEmojiOpen(false);
      return;
    }
    const start = el.selectionStart ?? inputText.length;
    const end = el.selectionEnd ?? inputText.length;
    const next = inputText.slice(0, start) + emoji + inputText.slice(end);
    onInputChange(next);
    setEmojiOpen(false);
    setTimeout(() => {
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    }, 0);
  };

  const handleImageFilesSelected = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const file of files) {
      await onUploadFileDirect?.(file);
    }
  };

  const startVoiceRecording = async () => {
    setVoiceError('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceError(t('Microphone recording is not supported in this environment'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recordChunksRef.current = [];
      cancelRecordRef.current = false;

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        if (recordTimerRef.current) {
          clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        setRecording(false);

        if (cancelRecordRef.current || recordChunksRef.current.length === 0) {
          return;
        }
        const finalType = recorder.mimeType || 'audio/webm';
        const ext = finalType.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(recordChunksRef.current, { type: finalType });
        const voiceFile = new File([blob], `${t('Voice message')}-${Date.now()}.${ext}`, { type: finalType });
        await onUploadFileDirect?.(voiceFile);
      };

      recorder.start();
      setRecordSeconds(0);
      setRecording(true);
      recordTimerRef.current = setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch (err) {
      setVoiceError(t('Cannot access microphone: {reason}', { reason: err.message || t('Please check system permissions') }));
    }
  };

  const stopVoiceRecording = (cancel = false) => {
    cancelRecordRef.current = cancel;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      setRecording(false);
    }
  };

  const directoryMap = useMemo(() => {
    const map = new Map();
    for (const u of directory || []) {
      map.set(u.user_id, u);
    }
    return map;
  }, [directory]);

  const resolveSenderProfile = (senderId) => {
    if (senderId === me?.userId) {
      return {
        displayName: myProfile?.displayname || senderId,
        mxcUrl: myProfile?.avatarUrl || null,
        preloadedUrl: avatarObjectUrl || null
      };
    }
    const dirUser = directoryMap.get(senderId);
    const roomMember = currentRoom?.getMember?.(senderId);
    const mxcUrl =
      dirUser?.avatar_url ||
      roomMember?.getMxcAvatarUrl?.() ||
      roomMember?.events?.member?.getContent?.()?.avatar_url ||
      null;
    const displayName = dirUser?.display_name || roomMember?.name || senderId;
    return { displayName, mxcUrl, preloadedUrl: null };
  };

  const handlePaste = (e) => {
    const items = e.clipboardData?.items;
    if (!items || !onUploadFileDirect) return;
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          void onUploadFileDirect(file);
          return;
        }
      }
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0 || !onUploadFileDirect) return;
    for (const file of files) {
      void onUploadFileDirect(file);
    }
  };

  const timelineItems = useMemo(() => {
    const GROUP_WINDOW_MS = 5 * 60 * 1000;
    const items = [];
    const len = messages.length;
    for (let idx = 0; idx < len; idx++) {
      const ev = messages[idx];
      const evId = ev.getId();
      const senderId = ev.getSender();
      const msgTs = ev.getTs?.() || 0;
      const prevEv = idx > 0 ? messages[idx - 1] : null;
      const nextEv = idx < len - 1 ? messages[idx + 1] : null;
      const prevTs = prevEv?.getTs?.() || 0;
      const nextTs = nextEv?.getTs?.() || 0;

      const showTimeDivider = !prevEv || (msgTs > 0 && prevTs > 0 && msgTs - prevTs > GROUP_WINDOW_MS);
      const isGroupStart = !prevEv || prevEv.getSender() !== senderId || showTimeDivider;
      const isGroupEnd =
        !nextEv ||
        nextEv.getSender() !== senderId ||
        (nextTs > 0 && msgTs > 0 && nextTs - msgTs > GROUP_WINDOW_MS);

      const groupPosClass =
        isGroupStart && isGroupEnd
          ? 'fb-single'
          : isGroupStart
            ? 'fb-first'
            : isGroupEnd
              ? 'fb-last'
              : 'fb-mid';

      items.push({
        kind: 'event',
        key: evId,
        ev,
        msgTs,
        showTimeDivider,
        isGroupStart,
        isGroupEnd,
        groupPosClass
      });
    }

    for (const item of outboxItems) {
      items.push({
        kind: 'outbox',
        key: `outbox-${item.id}`,
        item
      });
    }
    return items;
  }, [messages, outboxItems]);

  const timelineItemsRef = useRef(timelineItems);
  timelineItemsRef.current = timelineItems;

  // ==================== 消息列表滚动控制 ====================
  // 新消息/高度变化的跟随交给 followOutput（使用 'auto' 而非 'smooth'，避免动画与
  // 动态高度叠加导致跳动/滚不到底）。这里只处理「切换会话」和「自己发出新消息」
  // 两种需要强制贴底的显式意图。
  const lastItemKeyRef = useRef(null);

  const scrollTimelineToBottom = useCallback(() => {
    try {
      virtuosoRef.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'auto' });
    } catch (_) { }
  }, []);

  // 切换会话：重置并在下一帧滚到底（解密/图片加载后的高度变化由 followOutput 兜底）
  useEffect(() => {
    lastItemKeyRef.current = null;
    const raf = requestAnimationFrame(() => scrollTimelineToBottom());
    const timer = setTimeout(() => scrollTimelineToBottom(), 180);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [currentRoom?.roomId, scrollTimelineToBottom]);

  // 自己发出新消息：无论此前是否上翻，都强制滚到底
  useEffect(() => {
    const last = timelineItems[timelineItems.length - 1];
    const lastKey = last?.key ?? null;
    const isMyNewEvent =
      last?.kind === 'event' &&
      last.ev?.getSender() === me.userId &&
      lastKey !== lastItemKeyRef.current;
    lastItemKeyRef.current = lastKey;
    if (isMyNewEvent) {
      scrollTimelineToBottom();
      // 本地加密消息解密/图片加载后高度会变化，短延时补滚一次确保完全到底
      const timer = setTimeout(() => scrollTimelineToBottom(), 120);
      return () => clearTimeout(timer);
    }
  }, [timelineItems, me.userId, scrollTimelineToBottom]);

  // Keep Virtuoso scroll anchored when older messages are prepended
  useEffect(() => {
    const firstMsgKey = messages.length > 0 ? messages[0].getId() : null;
    if (prevFirstMsgKeyRef.current && firstMsgKey && prevFirstMsgKeyRef.current !== firstMsgKey) {
      const movedIdx = messages.findIndex((m) => m.getId() === prevFirstMsgKeyRef.current);
      if (movedIdx > 0) {
        setFirstItemIndex((prev) => prev - movedIdx);
      }
    }
    prevFirstMsgKeyRef.current = firstMsgKey;
  }, [messages]);

  useEffect(() => {
    if (!onRegisterScrollToEvent) return;
    onRegisterScrollToEvent((targetEventId) => {
      const idx = timelineItemsRef.current.findIndex((it) => it.key === targetEventId);
      if (idx < 0 || !virtuosoRef.current) return false;
      virtuosoRef.current.scrollToIndex({
        index: idx,
        align: 'center',
        behavior: 'smooth'
      });
      return true;
    });
  }, [onRegisterScrollToEvent]);

  const handleLoadOlder = async () => {
    if (!onLoadMoreHistory || !currentRoom || loadingHistoryRef.current || !hasMoreHistory) return;
    loadingHistoryRef.current = true;
    setLoadingHistory(true);
    try {
      const loaded = await onLoadMoreHistory(currentRoom);
      if (loaded === false) {
        setHasMoreHistory(false);
      }
    } finally {
      loadingHistoryRef.current = false;
      setLoadingHistory(false);
    }
  };

  const renderTimelineItem = (_index, row) => {
    const lastRowStyle = row === timelineItems[timelineItems.length - 1] ? { paddingBottom: '20px' } : undefined;
    if (row.kind === 'outbox') {
      const item = row.item;
      const myProf = resolveSenderProfile(me.userId);
      return (
        <div className="wc-virtuoso-row-wrap" style={lastRowStyle}>
          <div className="wc-msg-row fb-row mine fb-single">
            <UserAvatar
              userId={me.userId}
              displayName={myProf.displayName}
              mxcUrl={myProf.mxcUrl}
              preloadedUrl={myProf.preloadedUrl}
              baseUrl={baseUrl}
              accessToken={me?.accessToken}
              size={32}
            />
            <div className="wc-msg-col mine">
              <div className="wc-msg-author">
                <span>{myProf.displayName} {t('(Local Outbox)')}</span>
                {item.createdAt > 0 && (
                  <span className="wc-msg-time" title={formatFullTime(item.createdAt, lang)}>
                    {formatFriendlyTime(item.createdAt, lang)}
                  </span>
                )}
              </div>
              <div className="msg-bubble fb-bubble mine fb-single outbox-bubble">
                {item.replyTo && (
                  <div className="reply-quote">
                    <div className="reply-quote-sender">↩ {item.replyTo.sender}</div>
                    <div className="reply-quote-body">{item.replyTo.preview}</div>
                  </div>
                )}
                <div className="msg-text">
                  {item.kind === 'file'
                    ? t('📎 [Pending encrypted attachment] {name} ({size})', { name: item.fileName, size: formatFileSize(item.fileSize) })
                    : item.text}
                </div>
                <div className="outbox-footer">
                  <span className="msg-tag warn">⏳ {item.reason}</span>
                  <div className="outbox-actions">
                    <Button size="small" text={t('Retry')} onClick={() => onFlushOutbox(currentRoom.roomId)} />
                    <Button size="small" intent={Intent.DANGER} text={t('Cancel')} onClick={() => onRemoveOutboxItem(currentRoom.roomId, item.id)} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    const { ev, msgTs, showTimeDivider, isGroupStart, groupPosClass } = row;
    const evId = ev.getId();
    const senderId = ev.getSender();
    const isMine = senderId === me.userId;
    const isEncrypted = ev.isEncrypted();
    const isRedacted = ev.isRedacted?.() || redactedEventIds.has(evId);
    const isDecryptionFailure = !isRedacted && ev.isDecryptionFailure();
    const editedContent = !isRedacted ? editsByEventId[evId] : null;
    const content = editedContent || ev.getContent() || {};
    const isMedia = !isRedacted && (content.msgtype === 'm.image' || content.msgtype === 'm.file' || content.msgtype === 'm.audio');
    const reactionMap = reactionsByEventId[evId] || {};
    const reactionList = Object.values(reactionMap);

    const replyToId = !isRedacted ? getReplyToEventId(ev) : null;
    const replyTargetEv = replyToId
      ? (eventById[replyToId] || currentRoom.findEventById?.(replyToId) || fetchedReplyEvents[replyToId] || null)
      : null;
    const displayBody = content.body
      ? (replyToId ? stripReplyFallback(content.body) : content.body)
      : (ev.getType() === 'm.room.encrypted' ? t('[Decrypting...]') : JSON.stringify(content));

    const senderProf = resolveSenderProfile(senderId);

    return (
      <div className="wc-virtuoso-row-wrap" style={lastRowStyle}>
        {showTimeDivider && msgTs > 0 && (
          <div className="fb-time-divider" title={formatFullTime(msgTs, lang)}>
            <span>{formatFriendlyTime(msgTs, lang)}</span>
          </div>
        )}
        <div
          id={`msg-${evId}`}
          className={`wc-msg-row fb-row ${isMine ? 'mine' : ''} ${groupPosClass}`}
        >
          {isGroupStart ? (
            <UserAvatar
              userId={senderId}
              displayName={senderProf.displayName}
              mxcUrl={senderProf.mxcUrl}
              preloadedUrl={senderProf.preloadedUrl}
              baseUrl={baseUrl}
              accessToken={me?.accessToken}
              size={32}
            />
          ) : (
            <div className="fb-avatar-spacer" />
          )}

          <div className={`wc-msg-col ${isMine ? 'mine' : ''}`}>
            {isGroupStart && (
              <div className="wc-msg-author">
                <span>{senderProf.displayName}</span>
                {msgTs > 0 && !(isMobile && showTimeDivider) && (
                  <span className="wc-msg-time" title={formatFullTime(msgTs, lang)}>
                    {formatFriendlyTime(msgTs, lang)}
                  </span>
                )}
              </div>
            )}
            <div className="wc-bubble-wrap">
              <div
                className={`msg-bubble fb-bubble ${isMine ? 'mine' : ''} ${groupPosClass} ${highlightedEventId === evId ? 'msg-highlight' : ''} ${reactionList.length > 0 ? 'has-reactions' : ''}`}
              >
                {isGroupStart && (
                  <span className={`msg-bubble-arrow ${isMine ? 'mine' : ''}`}><svg width="9" height="8" viewBox="0 0 9 8" fill="none" xmlns="http://www.w3.org/2000/svg"><path fillRule="evenodd" clipRule="evenodd" d="M9.00004 8V0H4.82847C3.04666 0 2.15433 2.15428 3.41426 3.41421L8.00004 8H9.00004Z"></path></svg></span>
                )}

                {replyToId && (
                  <div
                    className="reply-quote"
                    title={t('Click to locate original message')}
                    onClick={() => onJumpToMessage(replyToId)}
                  >
                    <div className="reply-quote-sender">
                      ↩ {replyTargetEv ? resolveSenderProfile(replyTargetEv.getSender()).displayName : t('Original message')}
                    </div>
                    <div className="reply-quote-body">
                      {getEventPreview(replyTargetEv, replyToId)}
                    </div>
                  </div>
                )}

                {isRedacted ? (
                  <div className="msg-text msg-redacted">{t('[This message was recalled]')}</div>
                ) : isDecryptionFailure ? (
                  <div className="msg-text">{t('[Waiting for or unable to decrypt this Megolm message]')}</div>
                ) : isMedia ? (
                  renderMediaAttachment(content)
                ) : (
                  <div className="msg-text">
                    {displayBody}
                    {editedContent && <span className="msg-edited"> {t('(edited)')}</span>}
                  </div>
                )}

                {isDecryptionFailure && (
                  <div className="msg-tag warn">{t('⚠ Megolm decryption failed')}</div>
                )}
                {!isRedacted && !isDecryptionFailure && isEncrypted && (
                  <span
                    className="fb-e2ee-dot"
                    title={t('E2EE verified and encrypted')}
                    style={{ display: 'none' }}
                  >
                    <Icon icon="lock" size={10} />
                  </span>
                )}

                {!isRedacted && reactionList.length > 0 && (
                  <div className="msg-reactions fb-reactions">
                    {reactionList.map((r) => {
                      const senders = Array.from(r.senders.keys());
                      const myReactEvId = r.senders.get(me.userId) || null;
                      return (
                        <button
                          key={r.key}
                          type="button"
                          className={`reaction-pill ${myReactEvId ? 'active' : ''}`}
                          title={`${senders.join(', ')}${myReactEvId ? t(' (click to remove)') : t(' (click to +1)')}`}
                          onClick={() => onToggleReaction(evId, r.key, myReactEvId)}
                        >
                          <span>{r.key}</span>
                          <span className="reaction-count">{senders.length}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {!isRedacted && (
                <div className={`wc-hover-toolbar ${isMine ? 'mine' : ''}`}>
                  <ButtonGroup variant="minimal">
                    <Button
                      size="small"
                      variant="minimal"
                      icon="nest"
                      title={t('Reply to this message')}
                      onClick={() =>
                        onSetReplyingTo({
                          roomId: currentRoom.roomId,
                          eventId: evId,
                          sender: senderProf.displayName,
                          preview: getEventPreview(ev, evId)
                        })
                      }
                    />
                    <Divider />
                    {isMine && !isMedia && !isDecryptionFailure && (
                      <Button
                        size="small"
                        variant="minimal"
                        icon="edit"
                        title={t('Edit message')}
                        onClick={() => onStartEdit(evId, displayBody)}
                      />
                    )}
                    {isMine && (
                      <Button
                        size="small"
                        variant="minimal"
                        icon="undo"
                        intent={Intent.DANGER}
                        title={t('Recall message')}
                        onClick={() => onRedactMessage(evId)}
                      />
                    )}
                    {quickReactions.map((emoji) => {
                      const myReactEvId = reactionMap[emoji]?.senders?.get(me.userId) || null;
                      return (
                        <Button
                          size="small"
                          variant="minimal"
                          key={emoji}
                          active={myReactEvId !== null}
                          title={myReactEvId ? t('Remove reaction {emoji}', { emoji }) : t('React with {emoji}', { emoji })}
                          onClick={() => onToggleReaction(evId, emoji, myReactEvId)}
                          text={emoji}
                        />
                      );
                    })}
                  </ButtonGroup>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  // 切换会话时同步重置锚点：Virtuoso 以 key={roomId} 重新挂载，必须在挂载的同一帧
  // 就拿到正确的 firstItemIndex（而非等 useEffect 异步 set），否则 initialTopMostItemIndex
  // 会基于上一个房间的旧 firstItemIndex 计算，导致初始定位偏离、无法贴底。
  const currentRoomId = currentRoom?.roomId || null;
  if (prevRoomIdRef.current !== currentRoomId) {
    prevRoomIdRef.current = currentRoomId;
    prevFirstMsgKeyRef.current = messages.length > 0 ? messages[0].getId() : null;
    setFirstItemIndex(1_000_000);
    setHasMoreHistory(true);
  }

  if (!currentRoom) {
    return (
      <main className="chat-pane">
        <NonIdealState
          icon="lock"
          title="Enterprise E2EE IM"
          description={t('Select a conversation on the left to start end-to-end encrypted communication, or go to Contacts to start a DM')}
        />
      </main>
    );
  }

  return (
    <main
      className={`chat-pane ${dragOver ? 'wc-drag-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <div className="chat-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          {onBackToList && (
            <Button
              size="small"
              variant="minimal"
              icon="chevron-left"
              className="wc-mobile-back-btn"
              onClick={onBackToList}
              title={t('Back to conversation list')}
            />
          )}
          <div style={{ minWidth: 0 }}>
            <div className="chat-title">
              {client.isRoomEncrypted(currentRoom.roomId) && (
                <Icon icon="lock" size={14} intent={Intent.SUCCESS} />
              )}
              {currentRoom.name || currentRoom.roomId}
              {isPinned && (
                <Tag minimal={true} intent={Intent.PRIMARY} style={{ marginLeft: '8px' }}>{t('Pinned')}</Tag>
              )}
              {isMuted && (
                <Tag minimal={true} intent={Intent.WARNING} style={{ marginLeft: '6px' }}>{t('Muted')}</Tag>
              )}
            </div>
            <div className="chat-sub">
              {t('Members: {count} | {roomId}', { count: currentRoom.getJoinedMemberCount(), roomId: currentRoom.roomId })}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
          <Button
            size="small"
            variant="minimal"
            icon="pin"
            intent={isPinned ? Intent.PRIMARY : Intent.NONE}
            text={isPinned ? t('Unpin') : t('Pin')}
            onClick={onTogglePin}
          />
          <Button
            size="small"
            variant="minimal"
            icon="notifications-snooze"
            intent={isMuted ? Intent.WARNING : Intent.NONE}
            text={isMuted ? t('Unmute') : t('Mute')}
            onClick={onToggleMute}
          />
          <Button
            size="small"
            variant={isMobile ? 'minimal' : 'solid'}
            icon={isMobile ? 'more' : 'panel-stats'}
            intent={drawerOpen ? Intent.PRIMARY : Intent.NONE}
            text={isMobile ? undefined : t('Group Details')}
            title={t('Group Details')}
            onClick={onToggleDrawer}
          />
        </div>
      </div>

      <div className="wc-virtuoso-list">
        <Virtuoso
          key={currentRoom.roomId}
          ref={virtuosoRef}
          style={{ height: '100%', width: '100%', overflowX: 'hidden' }}
          data={timelineItems}
          firstItemIndex={firstItemIndex}
          initialTopMostItemIndex={Math.max(0, timelineItems.length - 1)}
          followOutput={(isAtBottom) => (isAtBottom ? 'auto' : false)}
          atBottomThreshold={80}
          startReached={handleLoadOlder}
          computeItemKey={(_idx, item) => item.key}
          itemContent={renderTimelineItem}
          components={{
            Header: () => (
              <div style={{ padding: '10px 20px 4px', textAlign: 'center', fontSize: '11px', color: 'var(--wc-text-3)' }}>
                {loadingHistory ? t('Loading earlier messages...') : hasMoreHistory ? t('Scroll up to load earlier messages') : t('All history loaded')}
              </div>
            )
          }}
        />
      </div>

      {roomE2eeHint && (
        <Callout
          intent={roomE2eeHint.type === 'warn' ? Intent.WARNING : Intent.PRIMARY}
          icon={roomE2eeHint.type === 'warn' ? 'warning-sign' : 'info-sign'}
          className="wc-e2ee-callout"
          compact={true}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '0.75rem' }}>
              {roomE2eeHint.type === 'warn'
                ? roomE2eeHint.text
                : t('{hint}; messages sent now will be stored in the local Outbox and sent end-to-end encrypted once the other party logs in and activates for the first time.', { hint: roomE2eeHint.text })}
            </span>
            <Button size="small" icon="refresh" variant="minimal" title={t('Refresh check')} onClick={() => onRefreshE2eeHint(currentRoom.roomId)} />
          </div>
        </Callout>
      )}

      {editingEvent && editingEvent.roomId === currentRoom.roomId && (
        <div className="reply-composer-bar">
          <div className="reply-composer-info">
            <span className="reply-composer-label">✎ {t('Editing message')}</span>
          </div>
          <Button size="small" variant="minimal" icon="cross" text={t('Cancel editing')} onClick={onCancelEdit} />
        </div>
      )}

      {!editingEvent && replyingTo && replyingTo.roomId === currentRoom.roomId && (
        <div className="reply-composer-bar">
          <div className="reply-composer-info">
            <span className="reply-composer-label">{t('↩ Replying to {sender}:', { sender: replyingTo.sender })}</span>
            <span className="reply-composer-preview">{replyingTo.preview}</span>
          </div>
          <Button size="small" variant="minimal" icon="cross" onClick={() => onSetReplyingTo(null)} />
        </div>
      )}

      <form
        className={`wc-composer-box ${isMobile ? 'mobile-compact' : ''}`}
        style={isMobile ? undefined : { height: `${composerHeight}px` }}
        onSubmit={onSendMessage}
      >
        {!isMobile && (
          <div
            className="wc-resize-handle-top"
            onMouseDown={onComposerResizeMouseDown}
            title={t('Drag to resize composer')}
          />
        )}
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            setMobilePlusOpen(false);
            handleImageFilesSelected(e);
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            setMobilePlusOpen(false);
            onFileSelected(e);
          }}
        />

        {isMobile ? (
          <>
            {voiceError && (
              <Callout intent={Intent.WARNING} icon="warning-sign" compact={true} style={{ marginBottom: '6px' }}>
                <div className="space-between">
                  <div className="flex-1">{voiceError}</div>
                  <Button size="small" variant="minimal" icon="cross" intent={Intent.WARNING} onClick={() => setVoiceError('')} />
                </div>
              </Callout>
            )}

            {recording ? (
              <div className="wc-mobile-recording-bar">
                <Tag intent={Intent.DANGER} icon="record" round>
                  {t('Recording {time}', { time: `${Math.floor(recordSeconds / 60)}:${String(recordSeconds % 60).padStart(2, '0')}` })}
                </Tag>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <Button size="small" variant="minimal" intent={Intent.DANGER} text={t('Cancel')} onClick={() => stopVoiceRecording(true)} />
                  <Button size="small" intent={Intent.PRIMARY} text={t('Send voice')} onClick={() => stopVoiceRecording(false)} />
                </div>
              </div>
            ) : (
              <div className="wc-mobile-composer-row">
                <Button
                  variant="minimal"
                  icon="microphone"
                  disabled={uploading}
                  onClick={() => {
                    setMobilePlusOpen(false);
                    startVoiceRecording();
                  }}
                  title={t('Record encrypted voice message')}
                />
                <TextArea
                  inputRef={textareaRef}
                  fill
                  rows={1}
                  autoResize
                  className="wc-composer-textarea wc-mobile-textarea"
                  placeholder={t('Type a message...')}
                  value={inputText}
                  onChange={(e) => onInputChange(e.target.value)}
                  onFocus={() => setMobilePlusOpen(false)}
                  onPaste={handlePaste}
                />
                <PopoverNext
                  isOpen={emojiOpen}
                  onInteraction={(next) => {
                    setEmojiOpen(next);
                    if (next) setMobilePlusOpen(false);
                  }}
                  placement={PopoverNextPlacement.TOP_END}
                  content={<EmojiPicker onSelect={insertEmoji} />}
                >
                  <Button variant="minimal" icon="emoji" title={t('Insert Emoji')} />
                </PopoverNext>

                {inputText.trim() || editingEvent ? (
                  <Button
                    intent={Intent.PRIMARY}
                    type="submit"
                    text={editingEvent ? t('Save') : t('Send')}
                    disabled={!inputText.trim() || uploading}
                  />
                ) : (
                  <Button
                    variant="minimal"
                    icon={mobilePlusOpen ? 'cross' : 'add'}
                    disabled={uploading}
                    onClick={() => setMobilePlusOpen((v) => !v)}
                    title={t('More actions')}
                  />
                )}
              </div>
            )}

            {uploading && (
              <div style={{ paddingTop: '4px' }}>
                <Tag minimal={true} intent={Intent.PRIMARY}>{t('Encrypting and uploading...')}</Tag>
              </div>
            )}

            {mobilePlusOpen && !recording && (
              <div className="wc-mobile-plus-tray">
                <button
                  type="button"
                  className="wc-mobile-plus-item"
                  onClick={() => imageInputRef.current?.click()}
                  disabled={uploading}
                >
                  <span className="wc-mobile-plus-icon"><Icon icon="media" size={20} /></span>
                  <span>{t('Image')}</span>
                </button>
                <button
                  type="button"
                  className="wc-mobile-plus-item"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                >
                  <span className="wc-mobile-plus-icon"><Icon icon="paperclip" size={20} /></span>
                  <span>{t('File')}</span>
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="wc-composer-toolbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <PopoverNext
                  isOpen={emojiOpen}
                  onInteraction={(next) => setEmojiOpen(next)}
                  placement={PopoverNextPlacement.TOP_START}
                  content={<EmojiPicker onSelect={insertEmoji} />}
                >
                  <Button size="small" variant="minimal" icon="emoji" text={t('Emoji')} title={t('Insert Emoji')} />
                </PopoverNext>

                <Button
                  size="small"
                  variant="minimal"
                  icon="media"
                  text={t('Image')}
                  disabled={uploading}
                  onClick={() => imageInputRef.current?.click()}
                  title={t('Insert image')}
                />
                <Button
                  size="small"
                  variant="minimal"
                  icon="paperclip"
                  text={t('File')}
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  title={t('Insert file')}
                />
                <Button
                  size="small"
                  variant="minimal"
                  icon={recording ? 'stop' : 'microphone'}
                  intent={recording ? Intent.DANGER : Intent.NONE}
                  text={recording ? t('Recording {time}', { time: `${Math.floor(recordSeconds / 60)}:${String(recordSeconds % 60).padStart(2, '0')}` }) : t('Voice')}
                  disabled={uploading}
                  onClick={() => (recording ? stopVoiceRecording(false) : startVoiceRecording())}
                  title={recording ? t('Click to stop and send voice') : t('Record encrypted voice message')}
                />
                {recording && (
                  <>
                    <Button size="small" intent={Intent.PRIMARY} text={t('Send voice')} onClick={() => stopVoiceRecording(false)} />
                    <Button size="small" variant="minimal" intent={Intent.DANGER} text={t('Cancel')} onClick={() => stopVoiceRecording(true)} />
                  </>
                )}
              </div>
              {uploading && <Tag minimal={true} intent={Intent.PRIMARY}>{t('Encrypting and uploading...')}</Tag>}
            </div>

            {voiceError && (
              <Callout intent={Intent.WARNING} icon="warning-sign" compact={true} style={{ marginBottom: '6px' }}>
                <div className="space-between">
                  <div className="flex-1">{voiceError}</div>
                  <Button size="small" variant="minimal" icon="cross" intent={Intent.WARNING} onClick={() => setVoiceError('')} />
                </div>
              </Callout>
            )}

            <TextArea
              inputRef={textareaRef}
              fill
              rows={3}
              className="wc-composer-textarea"
              placeholder={t('Type a message (Enter to send, Shift+Enter for newline, Ctrl+V to paste screenshots / drag & drop files)...')}
              value={inputText}
              onChange={(e) => onInputChange(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
                  e.preventDefault();
                  onSendMessage(e);
                }
              }}
            />

            <div className="wc-composer-footer">
              <span className="wc-composer-hint">{t('Enter to send · Shift+Enter for newline')}</span>
              <Button
                intent={Intent.PRIMARY}
                type="submit"
                icon="send-message"
                text={editingEvent ? t('Save') : t('Send')}
                disabled={!inputText.trim() || uploading}
              />
            </div>
          </>
        )}
      </form>
    </main>
  );
}
