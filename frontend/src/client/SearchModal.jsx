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
import { useL10n } from '../l10n';

function formatResultTime(ts, lang) {
  if (!ts) return '';
  try {
    return new Intl.DateTimeFormat(lang, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(ts));
  } catch (_) {
    return '';
  }
}

export default function SearchModal({ userId, rooms, currentRoomId, onSelectResult, onClose }) {
  const { t, lang } = useL10n();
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
      title={t('Local Encrypted Message Search')}
      icon="search"
      style={{ width: '620px', maxWidth: '94vw' }}
    >
      <DialogBody>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
          <div style={{ flex: 1 }}>
            <InputGroup
              leftIcon="search"
              placeholder={t('Enter keywords to search decrypted chat history (Chinese / English / sender)...')}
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
              { value: '', label: t('All conversations') },
              ...(currentRoomId ? [{ value: currentRoomId, label: t('Current conversation only') }] : []),
              ...rooms.map((r) => ({ value: r.roomId, label: r.name || r.roomId }))
            ]}
          />
        </div>

        <div style={{ marginBottom: '8px', fontSize: '12px', color: 'var(--wc-text-2)', display: 'flex', justifyContent: 'space-between' }}>
          <span style={{ display: 'none' }}>
            {isDesktop()
              ? t('🛡 SQLite FTS5 local offline index (plaintext never leaves device)')
              : t('🔍 Current conversation in-memory index (desktop supports persistent SQLite FTS5 full-text search)')}
          </span>
          {query.trim() && <span>{searching ? t('Searching...') : t('{count} results found', { count: results.length })}</span>}
        </div>

        <div className="wc-search-results">
          {!query.trim() ? (
            <NonIdealState
              icon="search-text"
              iconSize={36}
              title={t('Search local chat history')}
              description={t('All E2EE messages are indexed only after local decryption; the server cannot read them')}
            />
          ) : results.length === 0 && !searching ? (
            <NonIdealState icon="zoom-out" iconSize={36} title={t('No matching messages')} />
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
                    <Tag minimal={true} intent={Intent.PRIMARY}>{item.roomName || item.roomId}</Tag>
                    <span className="wc-search-sender">{item.sender}</span>
                  </div>
                  <span className="wc-search-time">{formatResultTime(item.ts, lang)}</span>
                </div>
                <div className="wc-search-body">{item.body}</div>
              </div>
            ))
          )}
        </div>
      </DialogBody>
      <DialogFooter
        actions={<Button text={t('Close (Esc)')} onClick={onClose} />}
      />
    </Dialog>
  );
}
