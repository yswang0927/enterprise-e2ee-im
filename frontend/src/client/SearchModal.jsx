import React, { useState, useEffect } from 'react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  HTMLSelect,
  InputGroup,
  Intent,
  NonIdealState,
  Tag
} from '@blueprintjs/core';
import { isDesktop, querySearchMessages } from '../platform/bridge.js';

function formatResultTime(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  } catch (_) {
    return '';
  }
}

export default function SearchModal({ userId, rooms, currentRoomId, onSelectResult, onClose }) {
  const [query, setQuery] = useState('');
  const [scopeRoomId, setScopeRoomId] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      return;
    }
    let active = true;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const hits = await querySearchMessages(userId, {
          query: q,
          roomId: scopeRoomId || null,
          limit: 60,
          fallbackRooms: rooms
        });
        if (active) setResults(hits || []);
      } finally {
        if (active) setSearching(false);
      }
    }, 150);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, scopeRoomId, userId, rooms]);

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title="本地加密消息搜索"
      icon="search"
      style={{ width: '620px', maxWidth: '94vw' }}
    >
      <DialogBody>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
          <div style={{ flex: 1 }}>
            <InputGroup
              leftIcon="search"
              placeholder="输入关键词搜索已解密聊天记录（支持中文 / 英文 / 发送人）..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
              rightElement={
                query ? <Button variant="minimal" icon="cross" onClick={() => setQuery('')} /> : undefined
              }
            />
          </div>
          <HTMLSelect
            value={scopeRoomId}
            onChange={(e) => setScopeRoomId(e.target.value)}
            options={[
              { value: '', label: '全部会话' },
              ...(currentRoomId ? [{ value: currentRoomId, label: '仅当前会话' }] : []),
              ...rooms.map((r) => ({ value: r.roomId, label: r.name || r.roomId }))
            ]}
          />
        </div>

        <div style={{ marginBottom: '8px', fontSize: '12px', color: '#6b7280', display: 'flex', justifyContent: 'space-between' }}>
          <span style={{ display: 'none' }}>
            {isDesktop()
              ? '🛡 SQLite FTS5 本机离线索引（明文不出设备）'
              : '🔍 当前会话内存索引（桌面端支持 SQLite FTS5 持久化全文检索）'}
          </span>
          {query.trim() && <span>{searching ? '检索中...' : `找到 ${results.length} 条结果`}</span>}
        </div>

        <div className="wc-search-results">
          {!query.trim() ? (
            <NonIdealState
              icon="search-text"
              iconSize={36}
              title="搜索本地聊天记录"
              description="所有 E2EE 消息仅在本地解密后建立索引，服务端无法读取"
            />
          ) : results.length === 0 && !searching ? (
            <NonIdealState icon="zoom-out" iconSize={36} title="未找到匹配消息" />
          ) : (
            results.map((item) => (
              <div
                key={`${item.roomId}-${item.eventId}`}
                className="wc-search-item"
                onClick={() => {
                  onSelectResult(item.roomId, item.eventId);
                  onClose();
                }}
              >
                <div className="wc-search-item-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Tag minimal intent={Intent.PRIMARY}>{item.roomName || item.roomId}</Tag>
                    <span className="wc-search-sender">{item.sender}</span>
                  </div>
                  <span className="wc-search-time">{formatResultTime(item.ts)}</span>
                </div>
                <div className="wc-search-body">{item.body}</div>
              </div>
            ))
          )}
        </div>
      </DialogBody>
      <DialogFooter
        actions={<Button text="关闭 (Esc)" onClick={onClose} />}
      />
    </Dialog>
  );
}
