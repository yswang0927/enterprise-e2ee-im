import React, { useState, useEffect, useRef, useCallback } from 'react';
import * as sdk from 'matrix-js-sdk';
import { Alert, Button, Callout, Checkbox, Collapse, Dialog, DialogBody, DialogFooter, FormGroup, Icon, InputGroup, Intent, Spinner, Tag, TextArea } from '@blueprintjs/core';
import {
  encryptAttachment,
  decryptAttachment,
  mxcToDownloadUrl,
  formatFileSize,
  readImageDimensions
} from './cryptoMedia.js';
import { getMediaCache, putMediaCache, clearMediaCache } from './platform/mediaCache.js';

import {
  isDesktop,
  isMobileApp,
  getInitialBaseUrl,
  getDeviceDisplayName,
  getPlatformConfig,
  persistHomeserverUrl,
  loadSessionsFromBridge,
  saveSessionsToBridge,
  setBadgeCount,
  showDesktopNotification,
  onNotificationClick,
  isWindowHidden,
  onWindowActiveChanged,
  openDecryptedFile,
  setNotificationsEnabled as persistNotificationsEnabled,
  requestNotificationPermission,
  indexSearchMessages,
  removeSearchIndexMessage,
  clearSearchIndex
} from './platform/bridge.js';
import SidebarNav from './client/SidebarNav.jsx';
import ConversationList from './client/ConversationList.jsx';
import ContactsView from './client/ContactsView.jsx';
import ChatPanel from './client/ChatPanel.jsx';
import RoomDrawer from './client/RoomDrawer.jsx';
import LogModal from './client/LogModal.jsx';
import CreateGroupModal from './client/CreateGroupModal.jsx';
import SearchModal from './client/SearchModal.jsx';
import ProfileModal from './client/ProfileModal.jsx';
import MobileMeView from './client/MobileMeView.jsx';
import { useIsMobile } from './client/useIsMobile.js';

import { copyText } from "./client/utils.js";
import { useL10n, translate } from './l10n';

const DEFAULT_BASE_URL = getInitialBaseUrl();

const SESSIONS_STORAGE_KEY = 'im_matrix_sessions_v1';
const LAST_SESSION_KEY = 'im_matrix_last_session_v1';
const TAB_SESSION_KEY = 'im_matrix_tab_user_v1';
const TAB_SWITCH_FLAG_KEY = 'im_matrix_tab_switch_v1';

// 4S (Secret Storage) 私钥按账号持久化：同一设备重启后 SDK 需要它解锁 SSSS 并加载密钥备份私钥，
// 否则会把同一设备误判为"新设备未解锁备份"。彻底退出登录时清除。
const getSsssKeyStorageKey = (userId) => `im_ssss_key_${userId}`;
function loadSsssKey(userId) {
  try {
    const raw = localStorage.getItem(getSsssKeyStorageKey(userId));
    if (!raw) return null;
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Uint8Array(arr) : null;
  } catch (_) {
    return null;
  }
}
function saveSsssKey(userId, key) {
  try {
    localStorage.setItem(getSsssKeyStorageKey(userId), JSON.stringify(Array.from(key || [])));
  } catch (_) { }
}
function clearSsssKey(userId) {
  try {
    localStorage.removeItem(getSsssKeyStorageKey(userId));
  } catch (_) { }
}

/**
 * 与 Cinny 保持一致的按账号独立 IndexedDB 命名规范：
 * - Sync 同步库: client@user:server
 * - Rust Crypto 加密库: crypto@user:server::matrix-sdk-crypto
 */
function getAccountDbNames(userId) {
  const syncDbName = `client${userId}`;
  const cryptoDbPrefix = `crypto${userId}`;
  return {
    syncDbName,
    cryptoDbPrefix,
    cryptoDbName: `${cryptoDbPrefix}::matrix-sdk-crypto`
  };
}

let sessionsCache = null;

function loadSavedSessions() {
  if (sessionsCache !== null) {
    return { ...sessionsCache };
  }
  try {
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (!raw) {
      sessionsCache = {};
      return {};
    }
    const parsed = JSON.parse(raw);
    sessionsCache = parsed && typeof parsed === 'object' ? parsed : {};
    return { ...sessionsCache };
  } catch (_) {
    sessionsCache = {};
    return {};
  }
}

function setSessionsCache(next) {
  sessionsCache = next && typeof next === 'object' ? { ...next } : {};
  return { ...sessionsCache };
}

function upsertSavedSession(session) {
  try {
    const all = loadSavedSessions();
    all[session.userId] = {
      baseUrl: session.baseUrl,
      userId: session.userId,
      deviceId: session.deviceId,
      accessToken: session.accessToken,
      savedAt: Date.now()
    };
    setSessionsCache(all);
    void saveSessionsToBridge(all);
    localStorage.setItem(LAST_SESSION_KEY, session.userId);
    sessionStorage.setItem(TAB_SESSION_KEY, session.userId);
    sessionStorage.removeItem(TAB_SWITCH_FLAG_KEY);
    return all;
  } catch (_) {
    return {};
  }
}

function removeSavedSession(userId) {
  try {
    const all = loadSavedSessions();
    delete all[userId];
    setSessionsCache(all);
    void saveSessionsToBridge(all);
    if (localStorage.getItem(LAST_SESSION_KEY) === userId) {
      const remaining = Object.keys(all);
      if (remaining.length > 0) {
        localStorage.setItem(LAST_SESSION_KEY, remaining[0]);
      } else {
        localStorage.removeItem(LAST_SESSION_KEY);
      }
    }
    if (sessionStorage.getItem(TAB_SESSION_KEY) === userId) {
      sessionStorage.removeItem(TAB_SESSION_KEY);
    }
    return all;
  } catch (_) {
    return {};
  }
}

function deleteIndexedDbByName(dbName) {
  if (typeof window === 'undefined' || !window.indexedDB || !dbName) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const timer = setTimeout(finish, 1500);
    try {
      const req = window.indexedDB.deleteDatabase(dbName);
      req.onsuccess = () => { clearTimeout(timer); finish(); };
      req.onerror = () => { clearTimeout(timer); finish(); };
      req.onblocked = () => { /* 若其他标签页占用，由超时兜底不卡死 */ };
    } catch (_) {
      clearTimeout(timer);
      finish();
    }
  });
}

async function deleteAccountIndexedDBs(userId) {
  if (!userId) return;
  const { syncDbName, cryptoDbName } = getAccountDbNames(userId);
  await Promise.all([
    deleteIndexedDbByName(syncDbName),
    deleteIndexedDbByName(cryptoDbName)
  ]);
}

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/**
 * 按 Matrix Recovery Key 规范 (Base58: 2字节头 0x8B 0x01 + 32字节密钥 + 1字节 XOR 校验位) 解码恢复密钥，
 * 避免 matrix-js-sdk 45.x 顶层未导出 decodeRecoveryKey 导致的兼容性问题。
 */
function decodeMatrixRecoveryKey(recoveryKey) {
  const cleaned = recoveryKey.replace(/\s+/g, '');
  if (!cleaned) throw new Error(translate('Recovery key cannot be empty'));

  let num = 0n;
  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE58_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) {
      throw new Error(translate('Recovery key contains invalid character: {char}', { char: cleaned[i] }));
    }
    num = num * 58n + BigInt(idx);
  }

  const bytes = new Uint8Array(35);
  for (let i = 34; i >= 0; i--) {
    bytes[i] = Number(num & 0xffn);
    num >>= 8n;
  }
  if (num !== 0n) {
    throw new Error(translate('Recovery key has an invalid length'));
  }

  if (bytes[0] !== 0x8b || bytes[1] !== 0x01) {
    throw new Error(translate('Recovery key prefix check failed (not a standard Matrix Recovery Key)'));
  }

  let parity = 0;
  for (let i = 0; i < 34; i++) {
    parity ^= bytes[i];
  }
  if (parity !== bytes[34]) {
    throw new Error(translate('Recovery key checksum mismatch; please check it was copied completely'));
  }

  return bytes.slice(2, 34);
}


/**
 * 从 Matrix 事件中提取 m.in_reply_to.event_id（同时兼容解密后的 content 与加密外层的 wireContent）
 */
function getReplyToEventId(ev) {
  if (!ev) return null;
  const contentRel = ev.getContent?.()?.['m.relates_to']?.['m.in_reply_to']?.event_id;
  if (contentRel) return contentRel;
  const wireRel = ev.getWireContent?.()?.['m.relates_to']?.['m.in_reply_to']?.event_id;
  if (wireRel) return wireRel;
  return ev.replyEventId || null;
}

/**
 * 按 Matrix Rich Replies 规范剥离消息体开头的 "> <@user> ..." 兼容引用前缀
 */
function stripReplyFallback(body) {
  if (typeof body !== 'string' || !body.startsWith('>')) return body || '';
  const lines = body.split('\n');
  let i = 0;
  while (i < lines.length && lines[i].startsWith('>')) {
    i++;
  }
  if (i === 0) return body;
  if (i < lines.length && lines[i].trim() === '') {
    i++;
  }
  const rest = lines.slice(i).join('\n');
  return rest.length > 0 ? rest : body;
}

/**
 * 构造发送给标准客户端（Cinny / Element Web）的 Matrix Rich Reply 消息体
 */
function buildTextMessageContent(text, replyTo) {
  if (!replyTo?.eventId) {
    return { msgtype: 'm.text', body: text };
  }
  const previewLines = (replyTo.preview || '').split('\n').slice(0, 3);
  const quoted = previewLines
    .map((line, idx) => (idx === 0 ? `> <${replyTo.sender}> ${line}` : `> ${line}`))
    .join('\n');
  return {
    msgtype: 'm.text',
    body: `${quoted}\n\n${text}`,
    'm.relates_to': {
      'm.in_reply_to': {
        event_id: replyTo.eventId
      }
    }
  };
}

const SAFE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/avif'
]);

const SAFE_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/wav',
  'audio/aac',
  'audio/flac'
]);

function MediaAttachment({ content, baseUrl, accessToken, userId }) {
  const { t } = useL10n();
  const [objectUrl, setObjectUrl] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const decryptedBufRef = useRef(null);

  const rawMime = (content.info?.mimetype || 'application/octet-stream').toLowerCase();
  const isImage = content.msgtype === 'm.image' && SAFE_IMAGE_MIMES.has(rawMime);
  const isAudio = content.msgtype === 'm.audio' && SAFE_AUDIO_MIMES.has(rawMime);
  const safeBlobMime = isImage || isAudio ? rawMime : 'application/octet-stream';
  const encryptedFile = content.file;
  const encryptedFileJson = encryptedFile ? JSON.stringify(encryptedFile) : '';
  const mxcUrl = encryptedFile ? encryptedFile.url : content.url;
  const fileName = content.filename || content.body || t('Unnamed file');
  const fileSize = content.info?.size;

  useEffect(() => {
    if (!mxcUrl) return;
    let active = true;
    let createdUrl = null;
    const parsedEncFile = encryptedFileJson ? JSON.parse(encryptedFileJson) : null;

    async function loadMedia() {
      setLoading(true);
      setError('');
      try {
        // 先查本地缓存（内存 → userData/media/<用户名> / IndexedDB），未命中才下载 + 解密
        let buf = await getMediaCache(userId, mxcUrl);
        if (!buf) {
          const httpUrl = mxcToDownloadUrl(baseUrl, mxcUrl);
          if (!httpUrl) throw new Error(t('Invalid mxc:// URL'));
          const res = await fetch(httpUrl, {
            headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}
          });
          if (!res.ok) throw new Error(t('Download failed ({status})', { status: res.status }));
          buf = await res.arrayBuffer();
          if (parsedEncFile) {
            buf = await decryptAttachment(buf, parsedEncFile);
          }
          // 解密成功后写缓存（Matrix 媒体不可变，缓存安全）；失败静默
          putMediaCache(userId, mxcUrl, buf);
        }
        decryptedBufRef.current = buf;
        const blob = new Blob([buf], { type: safeBlobMime });
        createdUrl = URL.createObjectURL(blob);
        if (active) setObjectUrl(createdUrl);
      } catch (e) {
        if (active) setError(e.message || t('Failed to load attachment'));
      } finally {
        if (active) setLoading(false);
      }
    }

    loadMedia();
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [mxcUrl, baseUrl, accessToken, encryptedFileJson, safeBlobMime]);

  if (error) {
    return <div className="media-err">⚠ {error}</div>;
  }

  if (isImage) {
    return (
      <div className="media-image-wrap">
        {loading || !objectUrl ? (
          <div className="media-loading">{t('Decrypting image...')}</div>
        ) : (
          <a href={objectUrl} target="_blank" rel="noreferrer" title={t('Click to view original image')}>
            <img src={objectUrl} alt={fileName} className="media-img" />
          </a>
        )}
        <div className="media-caption">
          {fileName} {fileSize ? `(${formatFileSize(fileSize)})` : ''}
        </div>
      </div>
    );
  }

  if (isAudio) {
    return (
      <div className="media-audio-wrap">
        {loading || !objectUrl ? (
          <div className="media-loading">{t('Decrypting audio...')}</div>
        ) : (
          <audio controls src={objectUrl} className="media-audio-player" />
        )}
        <div className="media-caption">
          🎤 {fileName} {fileSize ? `(${formatFileSize(fileSize)})` : ''}
        </div>
      </div>
    );
  }

  return (
    <div className="media-file-card">
      <div className="media-file-info">
        <div className="media-file-name">📄 {fileName}</div>
        <div className="media-file-size">
          {formatFileSize(fileSize)} {encryptedFile ? '· E2EE AES-CTR' : ''}
        </div>
      </div>
      {objectUrl ? (
        <div style={{ display: 'flex', gap: '4px', flexShrink: 0 }}>
          {isDesktop() && (
            <button
              type="button"
              className="btn-xs primary media-dl-btn"
              onClick={() => openDecryptedFile({ fileName, data: decryptedBufRef.current })}
            >
              {t('Open')}
            </button>
          )}
          <a href={objectUrl} download={fileName} className="btn-xs primary media-dl-btn">
            {t('Download')}
          </a>
        </div>
      ) : (
        <span className="media-loading">{loading ? t('Decrypting...') : ''}</span>
      )}
    </div>
  );
}

export default function App() {
  const { t } = useL10n();
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [useMemoryCrypto, setUseMemoryCrypto] = useState(false);
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [savedSessions, setSavedSessions] = useState(() => loadSavedSessions());
  const [restoringSession, setRestoringSession] = useState(() => {
    try {
      if (sessionStorage.getItem(TAB_SWITCH_FLAG_KEY) === '1') return false;
      const all = loadSavedSessions();
      const tabUser = sessionStorage.getItem(TAB_SESSION_KEY);
      if (tabUser && all[tabUser]) return true;
      const lastUser = localStorage.getItem(LAST_SESSION_KEY);
      return Boolean(lastUser && all[lastUser]);
    } catch (_) {
      return false;
    }
  });

  const [client, setClient] = useState(null);
  const [me, setMe] = useState(null);
  const [syncState, setSyncState] = useState('STOPPED');
  const [directory, setDirectory] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [invites, setInvites] = useState([]);
  const [currentRoomId, setCurrentRoomId] = useState(null);
  const [unreadMap, setUnreadMap] = useState({});
  const [timelineVersion, setTimelineVersion] = useState(0);
  const [inputText, setInputText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [logs, setLogs] = useState([]);

  // WeCom-style workbench state
  const isMobile = useIsMobile();
  const [activeNav, setActiveNav] = useState('messages');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileInitialTab, setProfileInitialTab] = useState('info');
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [myProfile, setMyProfile] = useState({ displayname: '', avatarUrl: null });
  const [avatarObjectUrl, setAvatarObjectUrl] = useState(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [drafts, setDrafts] = useState({});
  const [editingEvent, setEditingEvent] = useState(null);
  const [pinnedRoomIds, setPinnedRoomIds] = useState(() => new Set());
  const [mutedRoomIds, setMutedRoomIds] = useState(() => new Set());

  // E2EE Key Backup & Recovery Key state
  const [backupVersion, setBackupVersion] = useState(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [modalMode, setModalMode] = useState(null); // 'show-key' | 'restore-key' | null
  const [generatedRecoveryKey, setGeneratedRecoveryKey] = useState('');
  const [restoreKeyInput, setRestoreKeyInput] = useState('');
  const [recoveryCopied, setRecoveryCopied] = useState(false);

  // Reply 引用状态与跨页历史引用缓存
  const [replyingTo, setReplyingTo] = useState(null); // { roomId, eventId, sender, preview } | null
  const [highlightedEventId, setHighlightedEventId] = useState(null);
  const [fetchedReplyEvents, setFetchedReplyEvents] = useState({});
  const fetchingReplyIdsRef = useRef(new Set());

  // 方案 B: 发送端本地 Outbox 暂存队列（按 roomId 分组）
  const [outboxByRoom, setOutboxByRoom] = useState({});
  const [roomE2eeHint, setRoomE2eeHint] = useState(null); // { type: 'block' | 'warn', text: string } | null

  const currentRoomRef = useRef(null);
  const msgEndRef = useRef(null);
  const fileInputRef = useRef(null);
  const secretStorageKeyRef = useRef(null);
  const windowHiddenRef = useRef(false);
  const outboxRef = useRef({});
  const flushingRoomsRef = useRef(new Set());
  const creatingDmRef = useRef(new Set());
  const clientRef = useRef(null);
  const meRef = useRef(null);
  const baseUrlRef = useRef(baseUrl);
  const autoRestoreStartedRef = useRef(false);
  const expectedRoomPeersRef = useRef({});
  const roomE2eeHintRef = useRef(null);
  const lastHintRecheckAtRef = useRef(0);
  const lastSentReceiptRef = useRef({});

  useEffect(() => {
    currentRoomRef.current = currentRoomId;
  }, [currentRoomId]);

  useEffect(() => {
    clientRef.current = client;
  }, [client]);

  useEffect(() => {
    meRef.current = me;
  }, [me]);

  useEffect(() => {
    baseUrlRef.current = baseUrl;
  }, [baseUrl]);

  useEffect(() => {
    roomE2eeHintRef.current = roomE2eeHint;
  }, [roomE2eeHint]);

  // 桌面端窗口隐藏/失焦状态（Electron 隐藏窗口不触发 visibilitychange，需由主进程驱动）
  useEffect(() => {
    let alive = true;
    void isWindowHidden().then((hidden) => { if (alive) windowHiddenRef.current = hidden; });
    const off = onWindowActiveChanged((active) => { windowHiddenRef.current = !active; });
    return () => { alive = false; off?.(); };
  }, []);

  // #14 内存模式下页面关闭/刷新时通过 keepalive 自动注销临时设备，防止服务端僵尸设备累积
  useEffect(() => {
    if (!me || !me.memoryMode) return;
    const logoutUrl = `${baseUrlRef.current.replace(/\/$/, '')}/_matrix/client/v3/logout`;
    const handlePageHide = () => {
      try {
        fetch(logoutUrl, {
          method: 'POST',
          keepalive: true,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${me.accessToken}`
          },
          body: '{}'
        }).catch(() => { });
      } catch (_) { }
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => window.removeEventListener('pagehide', handlePageHide);
  }, [me, useMemoryCrypto]);

  // 若 Outbox 中有未发出的附件（File 对象无法持久化到 localStorage），刷新前提醒用户
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      const hasPendingFile = Object.values(outboxRef.current).some((items) =>
        (items || []).some((it) => it.kind === 'file')
      );
      if (hasPendingFile) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  const addLog = useCallback((msg, level = 'ok') => {
    const time = new Date().toLocaleTimeString();
    setLogs((prev) => [...prev.slice(-200), { id: Math.random(), time, msg, level }]);
  }, []);

  const markRoomAsRead = useCallback(async (cli, roomOrId) => {
    if (!cli || !roomOrId) return;
    const roomObj = typeof roomOrId === 'string' ? cli.getRoom(roomOrId) : roomOrId;
    if (!roomObj) return;
    const events = roomObj.getLiveTimeline?.()?.getEvents?.() || [];
    let latestServerEv = null;
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      const id = ev?.getId?.();
      if (id && id.startsWith('$')) {
        latestServerEv = ev;
        break;
      }
    }
    if (!latestServerEv) return;
    const evId = latestServerEv.getId();
    if (lastSentReceiptRef.current[roomObj.roomId] === evId) return;
    lastSentReceiptRef.current[roomObj.roomId] = evId;
    try {
      await cli.sendReadReceipt(latestServerEv);
    } catch (_) {
      delete lastSentReceiptRef.current[roomObj.roomId];
    }
  }, []);

  const refreshRooms = useCallback((cli) => {
    if (!cli) return;
    const all = cli.getRooms();
    const joined = all.filter((r) => r.getMyMembership() === 'join');
    const invited = all.filter((r) => r.getMyMembership() === 'invite');
    const nextPinned = new Set();
    const nextMuted = new Set();
    const myUid = meRef.current?.userId || cli.getUserId?.();
    for (const r of joined) {
      if (r.tags?.['m.favourite']) nextPinned.add(r.roomId);
      if (r.getAccountData?.('im.mute')?.getContent?.()?.muted) nextMuted.add(r.roomId);
    }
    setRooms([...joined]);
    setInvites([...invited]);
    setPinnedRoomIds(nextPinned);
    setMutedRoomIds(nextMuted);

    setUnreadMap((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const r of joined) {
        const isCurrentVisible = r.roomId === currentRoomRef.current && !windowHiddenRef.current;
        if (isCurrentVisible) {
          if (next[r.roomId]) {
            delete next[r.roomId];
            changed = true;
          }
          continue;
        }
        const serverUnread = Number(r.getUnreadNotificationCount?.('total') ?? r.getUnreadNotificationCount?.() ?? 0);
        const events = r.getLiveTimeline?.()?.getEvents?.() || [];
        const lastEv = events.length > 0 ? events[events.length - 1] : null;
        const readUpToId = myUid ? r.getEventReadUpTo?.(myUid) : null;
        const isReadOnOtherDevice = Boolean(readUpToId && lastEv && readUpToId === lastEv.getId());

        if (isReadOnOtherDevice || serverUnread === 0) {
          if (next[r.roomId]) {
            delete next[r.roomId];
            changed = true;
          }
        } else if (serverUnread > 0 && next[r.roomId] !== serverUnread) {
          next[r.roomId] = serverUnread;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const refreshBackupStatus = useCallback(async (cli, { promptIfMissing = false } = {}) => {
    try {
      const cryptoApi = cli?.getCrypto?.();
      if (!cryptoApi) return;
      const activeVer = await cryptoApi.getActiveSessionBackupVersion().catch(() => null);
      const info = typeof cryptoApi.getKeyBackupInfo === 'function'
        ? await cryptoApi.getKeyBackupInfo().catch(() => null)
        : null;
      const serverVer = info?.version || null;
      setBackupVersion(activeVer || serverVer || null);

      if (promptIfMissing && !meRef.current?.memoryMode) {
        const uid = meRef.current?.userId || '';
        const dismissKey = `im_backup_prompt_dismissed_${uid}`;
        let dismissed = false;
        try {
          dismissed = sessionStorage.getItem(dismissKey) === '1';
        } catch (_) { }

        if (!dismissed) {
          // 服务端有备份但本地尚未启用时，可能与 initRustCrypto 后台的 checkKeyBackupAndEnable 竞态；
          // 主动触发一次解锁：同一设备用持久化的 4S 私钥即可加载备份私钥并启用，避免误判为新设备。
          let effectiveActiveVer = activeVer;
          if (serverVer && !effectiveActiveVer && typeof cryptoApi.checkKeyBackupAndEnable === 'function') {
            await cryptoApi.checkKeyBackupAndEnable().catch(() => null);
            effectiveActiveVer = await cryptoApi.getActiveSessionBackupVersion().catch(() => null);
            if (effectiveActiveVer) setBackupVersion(effectiveActiveVer);
          }
          if (!effectiveActiveVer && !serverVer) {
            setModalMode((cur) => cur || 'prompt-setup-backup');
          } else if (serverVer && !effectiveActiveVer) {
            setModalMode((cur) => cur || 'prompt-restore-backup');
          }
        }
      }
    } catch (_) {
      setBackupVersion(null);
    }
  }, []);

  // ==================== 方案 B: 本地 Outbox 延迟加密发送 ====================

  const getOutboxStorageKey = useCallback((url, userId) => {
    return `im_outbox_${url}_${userId}`;
  }, []);

  const persistTextOutbox = useCallback((nextMap) => {
    const curMe = meRef.current;
    if (!curMe || curMe.memoryMode) return;
    try {
      const serializable = {};
      for (const [rid, items] of Object.entries(nextMap || {})) {
        const textItems = (items || []).filter((it) => it.kind === 'text');
        if (textItems.length > 0) {
          serializable[rid] = textItems;
        }
      }
      const key = getOutboxStorageKey(baseUrlRef.current, curMe.userId);
      if (Object.keys(serializable).length > 0) {
        localStorage.setItem(key, JSON.stringify(serializable));
      } else {
        localStorage.removeItem(key);
      }
    } catch (_) { }
  }, [getOutboxStorageKey]);

  const updateOutbox = useCallback((updater) => {
    setOutboxByRoom((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      outboxRef.current = next;
      persistTextOutbox(next);
      return next;
    });
  }, [persistTextOutbox]);

  const enqueueOutboxItem = useCallback((roomId, item) => {
    updateOutbox((prev) => ({
      ...prev,
      [roomId]: [...(prev[roomId] || []), item]
    }));
  }, [updateOutbox]);

  const removeOutboxItem = useCallback((roomId, itemId) => {
    updateOutbox((prev) => {
      const list = (prev[roomId] || []).filter((it) => it.id !== itemId);
      const next = { ...prev };
      if (list.length > 0) {
        next[roomId] = list;
      } else {
        delete next[roomId];
      }
      return next;
    });
  }, [updateOutbox]);

  /**
   * 校验加密房间内成员的入房状态与 E2EE 设备公钥激活状态（区分 1v1 单聊与群聊）：
   * - ready: false (mode='block') -> 房内尚无任何其他成员激活 E2EE 设备（或无人入房），消息应暂存本地 Outbox，待至少一名成员激活后自动加密补发。
   * - ready: true, warning (mode='warn') -> 群聊中已有部分成员激活 E2EE 设备、但仍有成员未首次登录激活（或未入房），不阻塞已激活成员聊天，但在输入框上方展示醒目风险提示。
   * - ready: true, warning: '' (mode='ok') -> 所有成员均已入房且激活 E2EE 设备。
   */
  const checkRoomRecipientsReady = useCallback(async (cli, roomId, accessToken, myUserId) => {
    if (!cli || !cli.isRoomEncrypted(roomId)) {
      return { ready: true, mode: 'ok', reason: '', warning: '', joinedOthers: [], unactivatedUsers: [] };
    }
    const room = cli.getRoom(roomId);
    const expectedPeers = (expectedRoomPeersRef.current[roomId] || []).filter((uid) => uid && uid !== myUserId);

    const joinedList = room
      ? (room.getJoinedMembers ? room.getJoinedMembers() : (room.getMembers ? room.getMembers().filter((m) => m.membership === 'join') : []))
      : [];
    const invitedList = room
      ? (room.getMembersWithMembership ? room.getMembersWithMembership('invite') : (room.getMembers ? room.getMembers().filter((m) => m.membership === 'invite') : []))
      : [];

    const joinedOthers = Array.from(new Set(
      joinedList.filter((m) => m.userId !== myUserId).map((m) => m.userId)
    ));
    const invitedOthers = Array.from(new Set(
      invitedList.filter((m) => m.userId !== myUserId).map((m) => m.userId)
    ));

    // 仅统计真实聊天消息发送者（排除服务端代写的 m.room.member 状态事件）
    if (room) {
      const messageSenders = new Set(
        room.getLiveTimeline().getEvents()
          .filter((ev) => ev.getType() === 'm.room.message' || ev.getType() === 'm.room.encrypted')
          .map((ev) => ev.getSender())
          .filter((s) => s && s !== myUserId)
      );
      for (const s of messageSenders) {
        if (!joinedOthers.includes(s)) {
          joinedOthers.push(s);
        }
      }
    }

    // 防止刚 createRoom 后的短暂 /sync 竞态（房间成员列表尚未同步到本地时，用建房时的目标成员兜底）
    if (joinedOthers.length > 0 || invitedOthers.length > 0) {
      delete expectedRoomPeersRef.current[roomId];
    } else if (expectedPeers.length > 0) {
      for (const uid of expectedPeers) {
        if (!joinedOthers.includes(uid)) joinedOthers.push(uid);
      }
    }

    // 情况 1：房间内没有任何其他已加入成员（例如 auto-join 关闭且对方尚未接受邀请）
    if (joinedOthers.length === 0 && invitedOthers.length > 0) {
      return {
        ready: false,
        mode: 'block',
        reason: t('Waiting for {users} to accept the invitation and activate their E2EE device', { users: invitedOthers.join(', ') }),
        warning: '',
        joinedOthers,
        unactivatedUsers: invitedOthers
      };
    }

    if (joinedOthers.length === 0) {
      return { ready: true, mode: 'ok', reason: '', warning: '', joinedOthers: [], unactivatedUsers: [] };
    }

    // 情况 2：查询房内所有其他成员（含已入房与待接受邀请）在服务端/Rust Crypto 上的 E2EE 设备公钥状态
    const allTargets = Array.from(new Set([...joinedOthers, ...invitedOthers]));
    let unactivatedJoined = [];
    let unactivatedInvited = [];

    try {
      const cryptoApi = cli.getCrypto?.();
      if (cryptoApi && typeof cryptoApi.getUserDeviceInfo === 'function') {
        const deviceMap = await cryptoApi.getUserDeviceInfo(allTargets, true);
        const hasDevice = (uid) => {
          const devs = deviceMap?.get ? deviceMap.get(uid) : deviceMap?.[uid];
          const count = devs instanceof Map ? devs.size : (devs ? Object.keys(devs).length : 0);
          return count > 0;
        };
        unactivatedJoined = joinedOthers.filter((uid) => !hasDevice(uid));
        unactivatedInvited = invitedOthers.filter((uid) => !hasDevice(uid));
      } else {
        const deviceKeysReq = {};
        for (const uid of allTargets) {
          deviceKeysReq[uid] = [];
        }
        const res = await fetch(`${baseUrlRef.current.replace(/\/$/, '')}/_matrix/client/v3/keys/query`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`
          },
          body: JSON.stringify({ device_keys: deviceKeysReq })
        });
        if (res.ok) {
          const data = await res.json();
          const dkMap = data.device_keys || {};
          const hasDevice = (uid) => Boolean(dkMap[uid] && Object.keys(dkMap[uid]).length > 0);
          unactivatedJoined = joinedOthers.filter((uid) => !hasDevice(uid));
          unactivatedInvited = invitedOthers.filter((uid) => !hasDevice(uid));
        }
      }
    } catch (_) {
      // 网络查询异常时不阻塞，交由 SDK 正常处理
      return { ready: true, mode: 'ok', reason: '', warning: '', joinedOthers, unactivatedUsers: [] };
    }

    const activatedJoined = joinedOthers.filter((uid) => !unactivatedJoined.includes(uid));
    const allUnactivated = Array.from(new Set([...unactivatedJoined, ...unactivatedInvited]));

    // 2a. 房内尚无任何已加入成员拥有 E2EE 设备公钥（单聊对方未激活，或群聊所有其他成员都从未登录）-> 暂存 Outbox
    if (activatedJoined.length === 0) {
      return {
        ready: false,
        mode: 'block',
        reason: t('Waiting for {users} to log in for the first time and activate their E2EE device', { users: allUnactivated.join(', ') }),
        warning: '',
        joinedOthers,
        unactivatedUsers: allUnactivated
      };
    }

    // 2b. 群聊部分激活：已有同事可正常解密，不阻塞发送，但明确提示哪些成员尚未激活设备（无法解密此时发出的消息）
    const warnParts = [];
    if (unactivatedJoined.length > 0) {
      warnParts.push(t('Group members {users} have not logged in for the first time to activate their E2EE device and cannot decrypt messages sent now (new messages they send after logging in can be decrypted normally)', { users: unactivatedJoined.join(', ') }));
    }
    if (invitedOthers.length > 0) {
      warnParts.push(t('{users} have not accepted the group invitation', { users: invitedOthers.join(', ') }));
    }
    if (warnParts.length > 0) {
      return {
        ready: true,
        mode: 'warn',
        reason: '',
        warning: warnParts.join('；'),
        joinedOthers,
        unactivatedUsers: allUnactivated
      };
    }

    return { ready: true, mode: 'ok', reason: '', warning: '', joinedOthers, unactivatedUsers: [] };
  }, []);

  const applyRoomE2eeCheckToBanner = useCallback((checkResult) => {
    if (!checkResult) {
      setRoomE2eeHint(null);
      return;
    }
    if (!checkResult.ready && checkResult.reason) {
      setRoomE2eeHint({ type: 'block', text: checkResult.reason });
    } else if (checkResult.warning) {
      setRoomE2eeHint({ type: 'warn', text: checkResult.warning });
    } else {
      setRoomE2eeHint(null);
    }
  }, []);

  const uploadAndSendFileNow = useCallback(async (cli, roomId, file) => {
    const isEncryptedRoom = cli.isRoomEncrypted(roomId);
    const isImage = file.type.startsWith('image/');
    const isAudio = file.type.startsWith('audio/');
    const info = {
      mimetype: file.type || 'application/octet-stream',
      size: file.size
    };
    if (isImage) {
      Object.assign(info, await readImageDimensions(file));
    }

    let msgContent;
    if (isEncryptedRoom) {
      addLog(t('Encrypting attachment on client: {name} ({size})...', { name: file.name, size: formatFileSize(file.size) }), 'ok');
      const { cipherBlob, fileMeta } = await encryptAttachment(file);
      const uploadRes = await cli.uploadContent(cipherBlob, {
        type: 'application/octet-stream',
        includeFilename: false
      });
      fileMeta.url = uploadRes.content_uri;
      msgContent = {
        msgtype: isImage ? 'm.image' : isAudio ? 'm.audio' : 'm.file',
        body: file.name,
        filename: file.name,
        info,
        file: fileMeta
      };
    } else {
      const uploadRes = await cli.uploadContent(file, {
        type: info.mimetype,
        name: file.name
      });
      msgContent = {
        msgtype: isImage ? 'm.image' : isAudio ? 'm.audio' : 'm.file',
        body: file.name,
        filename: file.name,
        info,
        url: uploadRes.content_uri
      };
    }

    await cli.sendMessage(roomId, msgContent);
    addLog(t('Sent {kind}: {name}', { kind: (isEncryptedRoom ? t('encrypted ') : '') + (isImage ? t('image') : isAudio ? t('voice') : t('file')), name: file.name }), 'ok');
  }, [addLog]);

  const flushOutboxForRoom = useCallback(async (roomId) => {
    const cli = clientRef.current;
    const curMe = meRef.current;
    if (!cli || !curMe) return;

    const pending = outboxRef.current[roomId];
    if (!pending || pending.length === 0) return;
    if (flushingRoomsRef.current.has(roomId)) return;

    flushingRoomsRef.current.add(roomId);
    try {
      const check = await checkRoomRecipientsReady(cli, roomId, curMe.accessToken, curMe.userId);
      if (!check.ready) return;

      const itemsToSend = [...(outboxRef.current[roomId] || [])];
      if (itemsToSend.length === 0) return;

      addLog(t('The other party is online and has activated their E2EE device; auto-resending {count} locally queued messages encrypted...', { count: itemsToSend.length }), 'ok');
      for (const item of itemsToSend) {
        try {
          if (item.kind === 'text') {
            if (item.replyTo?.eventId) {
              await cli.sendMessage(roomId, buildTextMessageContent(item.text, item.replyTo));
            } else {
              await cli.sendTextMessage(roomId, item.text);
            }
          } else if (item.kind === 'file' && item.file) {
            await uploadAndSendFileNow(cli, roomId, item.file);
          }
          removeOutboxItem(roomId, item.id);
        } catch (err) {
          addLog(t('Failed to resend queued messages: {message}', { message: err.message }), 'err');
          break;
        }
      }
      setTimelineVersion((v) => v + 1);
      if (roomId === currentRoomRef.current) {
        applyRoomE2eeCheckToBanner(check);
      }
    } finally {
      flushingRoomsRef.current.delete(roomId);
    }
  }, [addLog, applyRoomE2eeCheckToBanner, checkRoomRecipientsReady, removeOutboxItem, uploadAndSendFileNow]);

  const flushAllOutboxes = useCallback(async () => {
    const roomIds = Object.keys(outboxRef.current);
    for (const rid of roomIds) {
      await flushOutboxForRoom(rid);
    }
  }, [flushOutboxForRoom]);

  const refreshCurrentRoomE2eeHint = useCallback((cli, roomId, { force = false } = {}) => {
    const curMe = meRef.current;
    if (!cli || !curMe || !roomId) return;
    const now = Date.now();
    if (!force && now - lastHintRecheckAtRef.current < 1500) return;
    lastHintRecheckAtRef.current = now;
    checkRoomRecipientsReady(cli, roomId, curMe.accessToken, curMe.userId)
      .then((r) => {
        if (currentRoomRef.current === roomId) {
          applyRoomE2eeCheckToBanner(r);
        }
        if (r.ready) {
          flushOutboxForRoom(roomId);
        }
      })
      .catch(() => { });
  }, [applyRoomE2eeCheckToBanner, checkRoomRecipientsReady, flushOutboxForRoom]);

  /**
   * 统一的 Matrix 客户端启动入口（支持：首次密码登录、刷新自动免登恢复、多账号一键切换）。
   * 持久化模式下按 Cinny 规范为每个账号创建独立的 IndexedDBStore (client@user) 与
   * Rust Crypto 数据库 (crypto@user::matrix-sdk-crypto)。
   */
  const startMatrixSession = useCallback(async (session, { memoryMode = false, isRestore = false } = {}) => {
    const cleanBaseUrl = (session.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
    const { syncDbName, cryptoDbPrefix, cryptoDbName } = getAccountDbNames(session.userId);

    setBaseUrl(cleanBaseUrl);
    baseUrlRef.current = cleanBaseUrl;

    let store;
    if (!memoryMode && typeof window.indexedDB !== 'undefined') {
      store = new sdk.IndexedDBStore({
        indexedDB: window.indexedDB,
        localStorage: window.localStorage,
        dbName: syncDbName
      });
    }

    const cli = sdk.createClient({
      baseUrl: cleanBaseUrl,
      accessToken: session.accessToken,
      userId: session.userId,
      deviceId: session.deviceId,
      store,
      cryptoCallbacks: {
        getSecretStorageKey: async ({ keys }) => {
          const privateKey = secretStorageKeyRef.current || loadSsssKey(session.userId);
          if (!privateKey) return null;
          const keyId = Object.keys(keys || {})[0];
          return keyId ? [keyId, privateKey] : null;
        },
        cacheSecretStorageKey: (_keyId, _keyInfo, privateKey) => {
          secretStorageKeyRef.current = privateKey;
          saveSsssKey(session.userId, privateKey);
        }
      }
    });

    if (store) {
      addLog(t('Loading local sync database IndexedDB [{name}]...', { name: syncDbName }), 'ok');
      await store.startup();
    }

    const storeMode = memoryMode
      ? t('Temporary in-memory mode (not persisted)')
      : t('Dedicated IndexedDB [{name}]', { name: cryptoDbName });
    addLog(t('Initializing Rust Crypto WASM ({mode})...', { mode: storeMode }), 'ok');
    await cli.initRustCrypto(
      memoryMode
        ? { useIndexedDB: false }
        : { useIndexedDB: true, cryptoDatabasePrefix: cryptoDbPrefix }
    );
    addLog(t('Rust Crypto WASM initialized{restored}', { restored: isRestore ? t(' (previous session auto-restored)') : '' }), 'ok');

    let ownKeysChecked = false;
    let directoryLoaded = false;
    let initialSyncPrepared = false;
    const liveEncryptedNotified = new Set();
    const alreadyNotifiedIds = new Set();

    const extractIndexableItem = (ev, roomObj) => {
      if (!ev || !roomObj) return null;
      const t = ev.getType?.();
      if (t !== 'm.room.message' && t !== 'm.room.encrypted') return null;
      if (ev.isRedacted?.() || ev.isDecryptionFailure?.()) return null;
      const content = ev.getContent?.() || {};
      const rel = content['m.relates_to'];
      if (rel?.rel_type === 'm.replace' && rel?.event_id && content['m.new_content']?.body) {
        return {
          eventId: rel.event_id,
          roomId: roomObj.roomId,
          roomName: roomObj.name || roomObj.roomId,
          sender: ev.getSender?.() || '',
          ts: ev.getTs?.() || Date.now(),
          body: content['m.new_content'].body
        };
      }
      const body = content.body;
      if (!body || typeof body !== 'string') return null;
      return {
        eventId: ev.getId?.(),
        roomId: roomObj.roomId,
        roomName: roomObj.name || roomObj.roomId,
        sender: ev.getSender?.() || '',
        ts: ev.getTs?.() || Date.now(),
        body
      };
    };

    cli.on(sdk.ClientEvent.Sync, (state, _prevState, data) => {
      setSyncState(state);
      if (state === 'PREPARED') {
        initialSyncPrepared = true;
        const fromCache = Boolean(data?.fromCache);
        addLog(fromCache ? t('Restored room list from local IndexedDB cache') : t('Initial /sync complete (PREPARED)'), 'ok');
        refreshRooms(cli);
        refreshBackupStatus(cli, { promptIfMissing: true });
        flushAllOutboxes();
        requestNotificationPermission();

        // Batch-index existing decrypted messages into local SQLite FTS5
        if (isDesktop()) {
          const batch = [];
          for (const r of cli.getRooms()) {
            if (r.getMyMembership() !== 'join') continue;
            for (const ev of (r.getLiveTimeline?.()?.getEvents?.() || [])) {
              const item = extractIndexableItem(ev, r);
              if (item) batch.push(item);
            }
          }
          if (batch.length > 0) {
            void indexSearchMessages(session.userId, batch);
          }
        }

        if (!fromCache && !ownKeysChecked) {
          ownKeysChecked = true;
          const verifyOwnDeviceKeys = async (delaysMs = [1500, 2500, 4000]) => {
            for (let i = 0; i < delaysMs.length; i++) {
              await new Promise((resolve) => setTimeout(resolve, delaysMs[i]));
              if (clientRef.current !== cli) return;
              try {
                const r = await fetch(`${cleanBaseUrl}/_matrix/client/v3/keys/query`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${session.accessToken}`
                  },
                  body: JSON.stringify({ device_keys: { [session.userId]: [session.deviceId] } })
                });
                if (!r.ok) continue;
                const resData = await r.json();
                if (resData?.device_keys?.[session.userId]?.[session.deviceId]) {
                  return;
                }
              } catch (_) {
                return;
              }
            }
            if (clientRef.current === cli) {
              addLog(
                t('⚠ The server is missing device_keys for this device ({id})! Other parties will not be able to send encrypted messages to this device. Click "Log out" to clear the local IndexedDB for this account and log in again.', { id: session.deviceId }),
                'err'
              );
            }
          };
          verifyOwnDeviceKeys();
        }

        if (!directoryLoaded) {
          directoryLoaded = true;
          cli
            .searchUserDirectory({ term: '' })
            .then((res) => {
              setDirectory((res.results || []).filter((u) => u.user_id !== session.userId));
            })
            .catch(() => {
              directoryLoaded = false;
            });
        }
      } else if (state === 'SYNCING') {
        refreshRooms(cli);
        flushAllOutboxes();
        if (currentRoomRef.current && roomE2eeHintRef.current) {
          refreshCurrentRoomE2eeHint(cli, currentRoomRef.current);
        }
      } else if (state === 'ERROR' && data?.error?.httpStatus === 401) {
        addLog(t('Access token expired (401); please click "Log out" and log in again'), 'err');
      }
    });

    cli.on(sdk.RoomEvent.Timeline, (event, room, toStartOfTimeline) => {
      if (toStartOfTimeline) return;
      refreshRooms(cli);
      const type = event.getType();
      if (type === 'm.room.message' || type === 'm.room.encrypted') {
        const isEdit = event.getContent?.()?.['m.relates_to']?.rel_type === 'm.replace';
        const indexItem = extractIndexableItem(event, room);
        if (indexItem) {
          void indexSearchMessages(session.userId, [indexItem]);
        }

        const isRoomMuted = Boolean(room.getAccountData?.('im.mute')?.getContent?.()?.muted);
        const evId = event.getId();
        const shouldNotify =
          initialSyncPrepared &&
          !isEdit &&
          event.getSender() !== session.userId &&
          !isRoomMuted &&
          !alreadyNotifiedIds.has(evId) &&
          (room.roomId !== currentRoomRef.current || windowHiddenRef.current);

        if (room.roomId === currentRoomRef.current) {
          setTimelineVersion((v) => v + 1);
          if (!windowHiddenRef.current && event.getSender() !== session.userId) {
            void markRoomAsRead(cli, room);
          }
        } else if (!isEdit && event.getSender() !== session.userId) {
          const serverUnread = Number(room.getUnreadNotificationCount?.('total') ?? room.getUnreadNotificationCount?.() ?? 0);
          if (!serverUnread) {
            setUnreadMap((prev) => ({
              ...prev,
              [room.roomId]: (prev[room.roomId] || 0) + 1
            }));
          }
          addLog(t('Received new message in room [{name}]', { name: room.name || room.roomId }), 'ok');
        }

        if (shouldNotify) {
          if (type === 'm.room.encrypted') {
            liveEncryptedNotified.add(evId);
            setTimeout(() => {
              if (liveEncryptedNotified.delete(evId) && !alreadyNotifiedIds.has(evId)) {
                alreadyNotifiedIds.add(evId);
                showDesktopNotification({
                  title: room.name || t('New message'),
                  body: `${event.getSender()}: ${t('Received an encrypted message')}`,
                  roomId: room.roomId,
                  eventId: evId
                });
              }
            }, 1500);
          } else {
            alreadyNotifiedIds.add(evId);
            showDesktopNotification({
              title: room.name || t('New message'),
              body: `${event.getSender()}: ${event.getContent()?.body || t('Received a new message')}`,
              roomId: room.roomId,
              eventId: evId
            });
          }
        }
      } else if (type === 'm.reaction' || type === 'm.room.redaction') {
        if (type === 'm.room.redaction') {
          const targetId = event.getAssociatedId?.() || event.event?.redacts || event.getContent()?.redacts;
          if (targetId) {
            void removeSearchIndexMessage(session.userId, targetId);
          }
        }
        if (type === 'm.reaction') {
          const rel = event.getContent()?.['m.relates_to'];
          if (rel?.key) {
            addLog(t('Received reaction {emoji} ({sender})', { emoji: rel.key, sender: event.getSender() }), 'ok');
          }
        }
        if (room.roomId === currentRoomRef.current) {
          setTimelineVersion((v) => v + 1);
        }
      }
    });

    cli.on(sdk.RoomEvent.Receipt, (_event, room) => {
      if (!room) return;
      const myReadId = room.getEventReadUpTo?.(session.userId);
      const events = room.getLiveTimeline?.()?.getEvents?.() || [];
      const lastEv = events.length > 0 ? events[events.length - 1] : null;
      const serverUnread = Number(room.getUnreadNotificationCount?.('total') ?? room.getUnreadNotificationCount?.() ?? 0);
      if ((myReadId && lastEv && myReadId === lastEv.getId()) || serverUnread === 0) {
        setUnreadMap((prev) => {
          if (!prev[room.roomId]) return prev;
          const next = { ...prev };
          delete next[room.roomId];
          return next;
        });
      }
    });

    cli.on(sdk.RoomEvent.Redaction, (event, room) => {
      const targetId = event?.getAssociatedId?.() || event?.event?.redacts || event?.getContent?.()?.redacts;
      if (targetId) {
        void removeSearchIndexMessage(session.userId, targetId);
      }
      if (room?.roomId === currentRoomRef.current) {
        setTimelineVersion((v) => v + 1);
      }
    });

    cli.on(sdk.MatrixEventEvent.Decrypted, (event, err) => {
      const roomId = event.getRoomId();
      const rawEvId = event.getId() || '';
      const evId = rawEvId.slice(0, 10);
      if (err || event.isDecryptionFailure()) {
        const reason = err?.message || event.decryptionFailureReason || event.getContent()?.body || 'unknown';
        addLog(t('E2EE decryption failed: {id}... ({reason})', { id: evId, reason }), 'err');
      } else {
        addLog(t('E2EE decryption succeeded: {id}...', { id: evId }), 'ok');
        const roomObj = cli.getRoom(roomId);
        const indexItem = extractIndexableItem(event, roomObj);
        if (indexItem) {
          void indexSearchMessages(session.userId, [indexItem]);
        }
        const isFreshLive = (Date.now() - (event.getTs?.() || 0)) < 60_000;
        const wasQueued = liveEncryptedNotified.delete(rawEvId);
        if (
          initialSyncPrepared &&
          !alreadyNotifiedIds.has(rawEvId) &&
          event.getSender() !== session.userId &&
          (wasQueued || (isFreshLive && (roomId !== currentRoomRef.current || windowHiddenRef.current)))
        ) {
          const isRoomMuted = Boolean(roomObj?.getAccountData?.('im.mute')?.getContent?.()?.muted);
          if (!isRoomMuted) {
            alreadyNotifiedIds.add(rawEvId);
            const c = event.getContent?.() || {};
            const preview = c.msgtype === 'm.image'
              ? t('[Image]')
              : c.msgtype === 'm.file'
                ? t('[File] {name}', { name: c.body || '' })
                : c.msgtype === 'm.audio'
                  ? t('[Voice message]')
                  : (c.body || t('Received an encrypted message'));
            showDesktopNotification({
              title: roomObj?.name || t('New message'),
              body: `${event.getSender()}: ${preview}`,
              roomId,
              eventId: rawEvId
            });
          }
        }
      }
      if (roomId === currentRoomRef.current) {
        setTimelineVersion((v) => v + 1);
      }
    });

    cli.on(sdk.RoomMemberEvent.Membership, (_event, member) => {
      refreshRooms(cli);
      if (member?.roomId) {
        flushOutboxForRoom(member.roomId);
        if (member.roomId === currentRoomRef.current) {
          refreshCurrentRoomE2eeHint(cli, member.roomId, { force: true });
        }
      }
    });

    const meObj = {
      userId: session.userId,
      deviceId: session.deviceId,
      accessToken: session.accessToken,
      memoryMode
    };
    clientRef.current = cli;
    meRef.current = meObj;
    setClient(cli);
    setMe(meObj);

    if (!memoryMode) {
      const nextSessions = upsertSavedSession({
        baseUrl: cleanBaseUrl,
        userId: session.userId,
        deviceId: session.deviceId,
        accessToken: session.accessToken
      });
      setSavedSessions(nextSessions);
    }

    // 恢复该账号持久化在 localStorage 中的待发送文本 Outbox（内存无痕模式除外）
    if (memoryMode) {
      outboxRef.current = {};
      setOutboxByRoom({});
    } else {
      try {
        const savedRaw = localStorage.getItem(getOutboxStorageKey(cleanBaseUrl, session.userId));
        if (savedRaw) {
          const parsed = JSON.parse(savedRaw);
          if (parsed && typeof parsed === 'object') {
            outboxRef.current = parsed;
            setOutboxByRoom(parsed);
            const totalPending = Object.values(parsed).reduce((acc, arr) => acc + (arr?.length || 0), 0);
            if (totalPending > 0) {
              addLog(t('Restored {count} pending Outbox messages from local storage', { count: totalPending }), 'warn');
            }
          }
        } else {
          outboxRef.current = {};
          setOutboxByRoom({});
        }
      } catch (_) { }
    }

    // 若 IndexedDBStore 已加载本地房间，先立即渲染
    refreshRooms(cli);
    await cli.startClient({ initialSyncLimit: 50 });
    fetch(`${cleanBaseUrl}/_matrix/client/v3/profile/${encodeURIComponent(session.userId)}`, {
      headers: { Authorization: `Bearer ${session.accessToken}` }
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => {
        if (p) {
          setMyProfile({
            displayname: p.displayname || '',
            avatarUrl: p.avatar_url || null
          });
        }
      })
      .catch(() => { });
  }, [addLog, flushAllOutboxes, flushOutboxForRoom, getOutboxStorageKey, refreshBackupStatus, refreshCurrentRoomE2eeHint, refreshRooms]);

  // 页面刷新自动免密恢复当前标签页（或最近一次）的登录会话
  useEffect(() => {
    if (autoRestoreStartedRef.current) return;
    autoRestoreStartedRef.current = true;

    const tryAutoRestore = async () => {
      try {
        const bridged = await loadSessionsFromBridge();
        const all = setSessionsCache(bridged);
        setSavedSessions(all);

        const cfg = await getPlatformConfig();
        setNotificationsEnabled(cfg?.notificationsEnabled !== false);
        if ((isDesktop() || isMobileApp()) && cfg?.homeserverUrl) {
          setBaseUrl(cfg.homeserverUrl);
        }

        if (sessionStorage.getItem(TAB_SWITCH_FLAG_KEY) === '1') {
          setRestoringSession(false);
          return;
        }
        const tabUser = sessionStorage.getItem(TAB_SESSION_KEY);
        const lastUser = localStorage.getItem(LAST_SESSION_KEY);
        const candidate = (tabUser && all[tabUser]) || (lastUser && all[lastUser]) || null;
        if (!candidate || !candidate.accessToken || !candidate.userId || !candidate.deviceId) {
          setRestoringSession(false);
          return;
        }

        const cleanUrl = (candidate.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
        const whoamiRes = await fetch(`${cleanUrl}/_matrix/client/v3/account/whoami`, {
          headers: { Authorization: `Bearer ${candidate.accessToken}` }
        });

        if (whoamiRes.status === 401 || whoamiRes.status === 403) {
          // 服务端已清库或 Token 过期：自动清理该账号的失效会话与孤儿 IndexedDB，防止再次出现密钥失步
          const remaining = removeSavedSession(candidate.userId);
          setSavedSessions(remaining);
          await deleteAccountIndexedDBs(candidate.userId);
          setLoginError(t('The previous session for account {id} has expired; local cache was cleared automatically. Please log in again.', { id: candidate.userId }));
          setRestoringSession(false);
          return;
        }

        if (!whoamiRes.ok) {
          throw new Error(t('Session verification failed (HTTP {status})', { status: whoamiRes.status }));
        }

        const whoami = await whoamiRes.json();
        if (whoami.user_id && whoami.user_id !== candidate.userId) {
          const remaining = removeSavedSession(candidate.userId);
          setSavedSessions(remaining);
          await deleteAccountIndexedDBs(candidate.userId);
          setRestoringSession(false);
          return;
        }

        setUseMemoryCrypto(false);
        addLog(t('Detected a valid local session; restoring {userId} ({deviceId}) without password...', { userId: candidate.userId, deviceId: candidate.deviceId }), 'ok');
        await startMatrixSession(candidate, { memoryMode: false, isRestore: true });
      } catch (err) {
        console.error(err);
        setLoginError(t('Auto session restore failed: {reason}; please log in manually', { reason: err.message || String(err) }));
      } finally {
        setRestoringSession(false);
      }
    };

    tryAutoRestore();
  }, [addLog, startMatrixSession]);

  const handleResumeSession = async (session) => {
    if (!session || loggingIn) return;
    setLoggingIn(true);
    setLoginError('');
    try {
      const cleanUrl = (session.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
      const whoamiRes = await fetch(`${cleanUrl}/_matrix/client/v3/account/whoami`, {
        headers: { Authorization: `Bearer ${session.accessToken}` }
      });
      if (whoamiRes.status === 401 || whoamiRes.status === 403) {
        const remaining = removeSavedSession(session.userId);
        setSavedSessions(remaining);
        await deleteAccountIndexedDBs(session.userId);
        setLoginError(t('The token for account {id} has expired; local cache was cleared. Please log in with your password again.', { id: session.userId }));
        return;
      }
      if (!whoamiRes.ok) {
        throw new Error(t('Server verification failed ({status})', { status: whoamiRes.status }));
      }
      setUseMemoryCrypto(false);
      addLog(t('Switching to saved session: {userId} ({deviceId})', { userId: session.userId, deviceId: session.deviceId }), 'ok');
      await startMatrixSession(session, { memoryMode: false, isRestore: true });
    } catch (err) {
      console.error(err);
      setLoginError(err.message || String(err));
      addLog(t('Failed to restore session: {message}', { message: err.message }), 'err');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleForgetSavedSession = async (e, userId) => {
    e.stopPropagation();
    const all = loadSavedSessions();
    const target = all[userId];
    if (target?.accessToken && target?.baseUrl) {
      try {
        await fetch(`${target.baseUrl.replace(/\/$/, '')}/_matrix/client/v3/logout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${target.accessToken}`
          },
          body: '{}'
        });
      } catch (_) { }
    }
    const remaining = removeSavedSession(userId);
    setSavedSessions(remaining);
    await deleteAccountIndexedDBs(userId);
    try {
      if (target?.baseUrl) {
        localStorage.removeItem(getOutboxStorageKey(target.baseUrl, userId));
      }
    } catch (_) { }
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    void requestNotificationPermission();
    setLoggingIn(true);
    setLoginError('');
    
    try {
      const cleanBaseUrl = baseUrl.trim().replace(/\/$/, '');
      const cleanUser = username.trim();
      if (isDesktop() || isMobileApp()) {
        void persistHomeserverUrl(cleanBaseUrl);
      }

      const tempClient = sdk.createClient({ baseUrl: cleanBaseUrl });
      const deviceDisplayName = await getDeviceDisplayName({ ephemeral: useMemoryCrypto });
      const loginPayload = {
        identifier: { type: 'm.id.user', user: cleanUser },
        password,
        initial_device_display_name: deviceDisplayName
      };

      const loginRes = await tempClient.login('m.login.password', loginPayload);
      addLog(t('Login succeeded: {userId} ({deviceId})', { userId: loginRes.user_id, deviceId: loginRes.device_id }), 'ok');

      // 密码新登录会由服务端签发全新 device_id：
      // 若同账号此前在本地残留旧 device_id 的 IndexedDB，先清理并 best-effort 注销旧令牌，
      // 防止 Rust Crypto 打开旧加密库时发生 device_id 不匹配错误。
      if (!useMemoryCrypto) {
        const existingSaved = loadSavedSessions()[loginRes.user_id];
        if (existingSaved && existingSaved.deviceId !== loginRes.device_id && existingSaved.accessToken) {
          fetch(`${(existingSaved.baseUrl || cleanBaseUrl).replace(/\/$/, '')}/_matrix/client/v3/logout`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${existingSaved.accessToken}`
            },
            body: '{}'
          }).catch(() => { });
        }
        await deleteAccountIndexedDBs(loginRes.user_id);
      }

      await startMatrixSession(
        {
          baseUrl: cleanBaseUrl,
          userId: loginRes.user_id,
          deviceId: loginRes.device_id,
          accessToken: loginRes.access_token
        },
        { memoryMode: useMemoryCrypto, isRestore: false }
      );
      setPassword('');
    } catch (err) {
      console.error(err);
      setLoginError(err.message || String(err));
      addLog(t('Login failed: {message}', { message: err.message }), 'err');
    } finally {
      setLoggingIn(false);
    }
  };

  // ==================== E2EE Key Backup & Recovery ====================

  const handleSetupKeyBackup = async () => {
    if (!client) return;
    const cryptoApi = client.getCrypto();
    if (!cryptoApi) return;

    setBackupBusy(true);
    try {
      addLog(t('Generating a secure recovery key and initializing secure storage (SSSS)...'), 'ok');
      const recoveryKey = await cryptoApi.createRecoveryKeyFromPassphrase();
      secretStorageKeyRef.current = recoveryKey.privateKey;
      saveSsssKey(me.userId, recoveryKey.privateKey);

      await cryptoApi.bootstrapSecretStorage({
        createSecretStorageKey: async () => recoveryKey,
        setupNewSecretStorage: true
      });

      await cryptoApi.bootstrapCrossSigning({
        authUploadDeviceSigningKeys: async (makeRequest) => {
          try {
            await makeRequest({});
          } catch (err) {
            if (err?.httpStatus === 401 && err?.data?.flows) {
              const pwd = window.prompt(t('Resetting the cross-signing master key requires re-authentication. Please enter your current login password:'), password);
              if (!pwd) throw new Error(t('Cross-signing key reset cancelled'));
              await makeRequest({
                type: 'm.login.password',
                identifier: { type: 'm.id.user', user: me.userId },
                password: pwd,
                session: err.data.session
              });
            } else {
              throw err;
            }
          }
        }
      });

      await cryptoApi.resetKeyBackup();
      await refreshBackupStatus(client);

      setGeneratedRecoveryKey(recoveryKey.encodedPrivateKey);
      setModalMode('show-key');
      addLog(t('End-to-end key backup is enabled! Local Megolm keys are being encrypted and uploaded to the server automatically'), 'ok');
    } catch (err) {
      console.error(err);
      addLog(t('Failed to enable key backup: {message}', { message: err.message }), 'err');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreKeyBackup = async (e) => {
    e.preventDefault();
    const keyStr = restoreKeyInput.trim();
    if (!keyStr || !client) return;
    const cryptoApi = client.getCrypto();
    if (!cryptoApi) return;

    setBackupBusy(true);
    try {
      addLog(t('1/4 Verifying and decoding recovery key...'), 'ok');
      const decodedKey = decodeMatrixRecoveryKey(keyStr);
      secretStorageKeyRef.current = decodedKey;
      saveSsssKey(me.userId, decodedKey);

      addLog(t('2/4 Unlocking secure storage (SSSS) and loading backup private key...'), 'ok');
      await cryptoApi.bootstrapSecretStorage({
        setupNewSecretStorage: false
      });
      if (typeof cryptoApi.loadSessionBackupPrivateKeyFromSecretStorage === 'function') {
        await cryptoApi.loadSessionBackupPrivateKeyFromSecretStorage();
      }

      addLog(t('3/4 Verifying and enabling server-side key backup...'), 'ok');
      const checkRes = await cryptoApi.checkKeyBackupAndEnable();
      const backupVer = checkRes?.backupInfo?.version || (await cryptoApi.getActiveSessionBackupVersion());
      setBackupVersion(backupVer || null);
      addLog(t('Backup verification result: version={version}, trusted={trusted}', { version: backupVer || 'none', trusted: checkRes?.trustInfo?.trusted }), 'ok');

      addLog(t('4/4 Fetching and importing historical Megolm session keys from the server...'), 'ok');
      if (typeof cryptoApi.restoreKeyBackup === 'function') {
        const restoreRes = await cryptoApi.restoreKeyBackup();
        addLog(t('Restored Megolm keys from server: {imported} / {total}', { imported: restoreRes?.imported ?? 0, total: restoreRes?.total ?? 0 }), 'ok');
      } else if (typeof client.restoreKeyBackupWithSecretStorage === 'function') {
        const restoreRes = await client.restoreKeyBackupWithSecretStorage();
        addLog(t('Restored Megolm keys from server: {imported} / {total}', { imported: restoreRes?.imported ?? 0, total: restoreRes?.total ?? 0 }), 'ok');
      }

      // 主动触发当前已加载房间中所有密文消息的重新解密
      for (const room of client.getRooms()) {
        const events = room.getLiveTimeline().getEvents();
        for (const ev of events) {
          if (ev.isEncrypted() && ev.isDecryptionFailure()) {
            await client.decryptEventIfNeeded(ev).catch(() => { });
          }
        }
      }

      await refreshBackupStatus(client);
      setModalMode(null);
      setRestoreKeyInput('');
      setTimelineVersion((v) => v + 1);
      addLog(t('Historical key restore process complete!'), 'ok');
    } catch (err) {
      console.error(err);
      addLog(t('Failed to restore keys: {message}', { message: err.message }), 'err');
      alert(t('Failed to restore keys: {message}', { message: err.message }));
    } finally {
      setBackupBusy(false);
    }
  };

  // 切换账号：仅停止当前标签页的同步，保留服务端会话与该账号独立的 IndexedDB，回到登录/切换页
  const handleSwitchAccount = () => {
    if (client) {
      try {
        client.stopClient();
      } catch (_) { }
    }
    try {
      sessionStorage.setItem(TAB_SWITCH_FLAG_KEY, '1');
      sessionStorage.removeItem(TAB_SESSION_KEY);
    } catch (_) { }
    clientRef.current = null;
    meRef.current = null;
    currentRoomRef.current = null;
    outboxRef.current = {};
    secretStorageKeyRef.current = null;
    lastSentReceiptRef.current = {};
    fetchingReplyIdsRef.current.clear();
    expectedRoomPeersRef.current = {};
    flushingRoomsRef.current.clear();
    creatingDmRef.current = false;
    setClient(null);
    setMe(null);
    setSyncState('STOPPED');
    setRooms([]);
    setInvites([]);
    setDirectory([]);
    setCurrentRoomId(null);
    setUnreadMap({});
    setOutboxByRoom({});
    setReplyingTo(null);
    setEditingEvent(null);
    setInputText('');
    setDrafts({});
    setPinnedRoomIds(new Set());
    setMutedRoomIds(new Set());
    setMyProfile({ displayname: '', avatarUrl: null });
    setGeneratedRecoveryKey('');
    setRestoreKeyInput('');
    setDrawerOpen(false);
    setLogsOpen(false);
    setSearchOpen(false);
    setProfileOpen(false);
    setCreateGroupOpen(false);
    setModalMode(null);
    setRoomE2eeHint(null);
    setBackupVersion(null);
    setFetchedReplyEvents({});
    setSavedSessions(loadSavedSessions());
  };

  // 彻底退出：注销服务端设备，仅清理当前账号独立的 IndexedDB (client@user 与 crypto@user::matrix-sdk-crypto)
  const handleLogout = async () => {
    const logoutUserId = me?.userId;
    const logoutBaseUrl = baseUrlRef.current;
    if (client) {
      try {
        client.stopClient();
        await client.logout();
      } catch (_) { }
      try {
        await client.clearStores();
      } catch (_) { }
    }
    if (logoutUserId) {
      await deleteAccountIndexedDBs(logoutUserId);
      await clearSearchIndex(logoutUserId);
      // 清除该账号的解密媒体缓存（userData/media/<userId> / IndexedDB）
      await clearMediaCache(logoutUserId);
      const remaining = removeSavedSession(logoutUserId);
      await saveSessionsToBridge(remaining);
      setSavedSessions(remaining);
      try {
        localStorage.removeItem(getOutboxStorageKey(logoutBaseUrl, logoutUserId));
      } catch (_) { }
      clearSsssKey(logoutUserId);
    }
    secretStorageKeyRef.current = null;
    try {
      sessionStorage.setItem(TAB_SWITCH_FLAG_KEY, '1');
      sessionStorage.removeItem(TAB_SESSION_KEY);
    } catch (_) { }
    window.location.reload();
  };

  const openRoom = (roomId) => {
    const prevRoomId = currentRoomRef.current;
    if (prevRoomId && prevRoomId !== roomId) {
      setDrafts((prev) => ({ ...prev, [prevRoomId]: inputText }));
    }
    setActiveNav('messages');
    setCurrentRoomId(roomId);
    setInputText(drafts[roomId] || '');
    setEditingEvent(null);
    setReplyingTo((prev) => (prev && prev.roomId === roomId ? prev : null));
    setUnreadMap((prev) => {
      const next = { ...prev };
      delete next[roomId];
      return next;
    });
    setTimelineVersion((v) => v + 1);
    if (client && me) {
      void markRoomAsRead(client, roomId);
      refreshCurrentRoomE2eeHint(client, roomId, { force: true });
    }
  };

  useEffect(() => {
    const handleFocusOrVisible = () => {
      if (document.hidden) return;
      const rid = currentRoomRef.current;
      const cli = clientRef.current;
      if (!rid || !cli) return;
      setUnreadMap((prev) => {
        if (!prev[rid]) return prev;
        const next = { ...prev };
        delete next[rid];
        return next;
      });
      void markRoomAsRead(cli, rid);
    };
    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);
    return () => {
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, [markRoomAsRead]);

  const openRoomRef = useRef(openRoom);
  openRoomRef.current = openRoom;
  const jumpToMessageRef = useRef(null);
  const virtuosoScrollToRef = useRef(null);

  useEffect(() => {
    const totalUnread = Object.values(unreadMap).reduce((sum, n) => sum + (Number(n) || 0), 0);
    setBadgeCount(totalUnread);
  }, [unreadMap]);

  useEffect(() => {
    return onNotificationClick(({ roomId, eventId }) => {
      if (roomId) {
        openRoomRef.current(roomId);
        if (eventId) {
          setTimeout(() => jumpToMessageRef.current?.(eventId), 150);
        }
      }
    });
  }, []);

  useEffect(() => {
    const mxc = myProfile?.avatarUrl;
    const token = me?.accessToken;
    if (!mxc || !token) {
      setAvatarObjectUrl(null);
      return;
    }
    let active = true;
    let createdUrl = null;

    async function loadAvatar() {
      // 头像未加密，但同样走媒体缓存：避免每次登录都重新下载
      let buf = await getMediaCache(me?.userId, mxc);
      if (!buf) {
        const httpUrl = mxcToDownloadUrl(baseUrl, mxc);
        if (!httpUrl) return;
        const res = await fetch(httpUrl, { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) return;
        buf = await res.arrayBuffer();
        putMediaCache(me?.userId, mxc, buf);
      }
      if (!active || !buf) return;
      const blob = new Blob([buf]);
      createdUrl = URL.createObjectURL(blob);
      setAvatarObjectUrl(createdUrl);
    }

    loadAvatar();
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [myProfile?.avatarUrl, baseUrl, me?.accessToken]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (meRef.current) {
          setSearchOpen((v) => !v);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const findExistingDM = (cli, myUserId, targetUserId) => {
    const allRooms = cli.getRooms();
    for (const r of allRooms) {
      const myMem = r.getMyMembership();
      if (myMem !== 'join' && myMem !== 'invite') continue;
      const members = r.getMembers ? r.getMembers() : [];
      const activeMembers = members.filter((m) => m.membership === 'join' || m.membership === 'invite');
      if (activeMembers.length === 2) {
        const ids = activeMembers.map((m) => m.userId);
        if (ids.includes(myUserId) && ids.includes(targetUserId)) {
          return r;
        }
      }
    }
    return null;
  };

  const startEncryptedDM = async (targetUser) => {
    if (!client || !me) return;
    const targetId = targetUser.user_id;

    // 1. 查找是否已存在与该成员的 1v1 单聊（含对方已发起的待接受邀请）
    const existing = findExistingDM(client, me.userId, targetId);
    if (existing) {
      if (existing.getMyMembership() === 'invite') {
        try {
          await client.joinRoom(existing.roomId);
          addLog(t('The other party started a DM; auto-accepted and opened conversation: {id}', { id: existing.roomId }), 'ok');
          refreshRooms(client);
        } catch (err) {
          addLog(t('Failed to join existing DM: {message}', { message: err.message }), 'err');
          return;
        }
      } else {
        addLog(t('A DM conversation with {id} already exists; switching to it', { id: targetId }), 'ok');
      }
      openRoom(existing.roomId);
      return;
    }

    // 2. 防抖/防连点锁，避免连续快速点击并发创建多个房间
    if (creatingDmRef.current.has(targetId)) return;
    creatingDmRef.current.add(targetId);

    try {
      const res = await client.createRoom({
        is_direct: true,
        invite: [targetId],
        name: `${me.userId.split(':')[0].slice(1)} & ${targetId.split(':')[0].slice(1)}`,
        initial_state: [
          {
            type: 'm.room.encryption',
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' }
          }
        ]
      });
      expectedRoomPeersRef.current[res.room_id] = [targetId];
      addLog(t('Created E2EE DM room: {id}', { id: res.room_id }), 'ok');
      for (let attempt = 0; attempt < 15; attempt++) {
        if (client.getRoom(res.room_id)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      refreshRooms(client);
      openRoom(res.room_id);
    } catch (err) {
      addLog(t('Failed to create DM: {message}', { message: err.message }), 'err');
    } finally {
      setTimeout(() => {
        creatingDmRef.current.delete(targetId);
      }, 500);
    }
  };

  const createEncryptedGroup = async (name, selectedUserIds) => {
    if (!client || !name) return;
    try {
      const inviteIds = Array.isArray(selectedUserIds) ? selectedUserIds : [];
      const res = await client.createRoom({
        name,
        invite: inviteIds,
        initial_state: [
          {
            type: 'm.room.encryption',
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' }
          }
        ]
      });
      expectedRoomPeersRef.current[res.room_id] = inviteIds;
      addLog(t('Created E2EE group [{name}] ({id}) with {count} members', { name, id: res.room_id, count: inviteIds.length + 1 }), 'ok');
      for (let attempt = 0; attempt < 15; attempt++) {
        if (client.getRoom(res.room_id)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      refreshRooms(client);
      openRoom(res.room_id);
    } catch (err) {
      addLog(t('Failed to create group: {message}', { message: err.message }), 'err');
    }
  };

  const acceptInvite = async (roomId) => {
    if (!client) return;
    try {
      await client.joinRoom(roomId);
      addLog(t('Joined room: {id}', { id: roomId }), 'ok');
      refreshRooms(client);
      openRoom(roomId);
    } catch (err) {
      addLog(t('Failed to join room: {message}', { message: err.message }), 'err');
    }
  };

  const inviteMemberToRoom = async (targetUserId) => {
    if (!client || !currentRoomId || !targetUserId) return;
    try {
      await client.invite(currentRoomId, targetUserId.trim());
      addLog(t('Invited {id} to the current conversation', { id: targetUserId.trim() }), 'ok');
      setTimeout(() => {
        refreshRooms(client);
        refreshCurrentRoomE2eeHint(client, currentRoomId, { force: true });
      }, 250);
    } catch (err) {
      addLog(t('Failed to invite member: {message}', { message: err.message }), 'err');
      throw err;
    }
  };

  const kickMember = async (targetUserId) => {
    if (!client || !currentRoomId || !targetUserId) return;
    try {
      await client.kick(currentRoomId, targetUserId.trim(), 'Removed by admin');
      addLog(t('Removed {id}; matrix-js-sdk will automatically rotate the Megolm group key', { id: targetUserId.trim() }), 'warn');
      setTimeout(() => {
        refreshRooms(client);
        refreshCurrentRoomE2eeHint(client, currentRoomId, { force: true });
      }, 250);
    } catch (err) {
      addLog(t('Failed to remove member: {message}', { message: err.message }), 'err');
      throw err;
    }
  };

  const leaveCurrentRoom = async (roomId) => {
    if (!client || !roomId) return;
    try {
      await client.leave(roomId);
      addLog(t('Left conversation {id}', { id: roomId }), 'warn');
      setDrawerOpen(false);
      if (currentRoomId === roomId) {
        setCurrentRoomId(null);
      }
      refreshRooms(client);
    } catch (err) {
      addLog(t('Failed to leave conversation: {message}', { message: err.message }), 'err');
      throw err;
    }
  };

  const togglePinRoom = async (roomId) => {
    if (!client || !roomId) return;
    const pinned = pinnedRoomIds.has(roomId);
    try {
      if (pinned) {
        await client.deleteRoomTag(roomId, 'm.favourite');
      } else {
        await client.setRoomTag(roomId, 'm.favourite', { order: 0.5 });
      }
      setPinnedRoomIds((prev) => {
        const next = new Set(prev);
        if (pinned) next.delete(roomId);
        else next.add(roomId);
        return next;
      });
    } catch (err) {
      addLog(t('Failed to update pinned state: {message}', { message: err.message }), 'err');
    }
  };

  const toggleMuteRoom = async (roomId) => {
    if (!client || !roomId) return;
    const muted = mutedRoomIds.has(roomId);
    try {
      await client.setRoomAccountData(roomId, 'im.mute', { muted: !muted });
      setMutedRoomIds((prev) => {
        const next = new Set(prev);
        if (muted) next.delete(roomId);
        else next.add(roomId);
        return next;
      });
    } catch (err) {
      addLog(t('Failed to update mute setting: {message}', { message: err.message }), 'err');
    }
  };

  const redactMessage = async (eventId) => {
    if (!client || !currentRoomId || !eventId) return;
    try {
      await client.redactEvent(currentRoomId, eventId);
      addLog(t('Redacted message {id}...', { id: eventId.slice(0, 10) }), 'ok');
      setTimelineVersion((v) => v + 1);
    } catch (err) {
      addLog(t('Failed to redact message: {message}', { message: err.message }), 'err');
    }
  };

  const sendMessage = async (e) => {
    e.preventDefault();
    const text = inputText.trim();
    if (!text || !client || !currentRoomId || !me) return;

    if (editingEvent && editingEvent.roomId === currentRoomId) {
      try {
        await client.sendMessage(currentRoomId, {
          msgtype: 'm.text',
          body: `* ${text}`,
          'm.new_content': { msgtype: 'm.text', body: text },
          'm.relates_to': { rel_type: 'm.replace', event_id: editingEvent.eventId }
        });
        setEditingEvent(null);
        setInputText('');
        setDrafts((prev) => ({ ...prev, [currentRoomId]: '' }));
        setTimelineVersion((v) => v + 1);
      } catch (err) {
        addLog(t('Failed to edit message: {message}', { message: err.message }), 'err');
      }
      return;
    }

    const activeReply = replyingTo && replyingTo.roomId === currentRoomId ? replyingTo : null;
    try {
      setInputText('');
      setDrafts((prev) => ({ ...prev, [currentRoomId]: '' }));
      setReplyingTo(null);
      const check = await checkRoomRecipientsReady(client, currentRoomId, me.accessToken, me.userId);
      applyRoomE2eeCheckToBanner(check);
      if (!check.ready) {
        enqueueOutboxItem(currentRoomId, {
          id: `outbox_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          kind: 'text',
          text,
          replyTo: activeReply,
          reason: check.reason,
          createdAt: Date.now()
        });
        addLog(t('Queued in local Outbox ({reason}); will be sent encrypted once the other party comes online and activates', { reason: check.reason }), 'warn');
        setTimelineVersion((v) => v + 1);
        return;
      }
      if (check.warning) {
        addLog(`⚠ ${check.warning}`, 'warn');
      }
      if (activeReply) {
        await client.sendMessage(currentRoomId, buildTextMessageContent(text, activeReply));
      } else {
        await client.sendTextMessage(currentRoomId, text);
      }
      setTimelineVersion((v) => v + 1);
    } catch (err) {
      addLog(t('Failed to send: {message}', { message: err.message }), 'err');
    }
  };

  const uploadFileDirect = async (file) => {
    if (!file || !client || !currentRoomId || !me) return;

    setUploading(true);
    try {
      const check = await checkRoomRecipientsReady(client, currentRoomId, me.accessToken, me.userId);
      applyRoomE2eeCheckToBanner(check);
      if (!check.ready) {
        enqueueOutboxItem(currentRoomId, {
          id: `outbox_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          kind: 'file',
          file,
          fileName: file.name,
          fileSize: file.size,
          reason: check.reason,
          createdAt: Date.now()
        });
        addLog(t('Attachment [{name}] queued in local Outbox ({reason}); will be uploaded and sent encrypted once the other party comes online', { name: file.name, reason: check.reason }), 'warn');
        setTimelineVersion((v) => v + 1);
        return;
      }
      if (check.warning) {
        addLog(`⚠ ${check.warning}`, 'warn');
      }
      await uploadAndSendFileNow(client, currentRoomId, file);
      setTimelineVersion((v) => v + 1);
    } catch (err) {
      console.error(err);
      addLog(t('Failed to send attachment: {message}', { message: err.message }), 'err');
    } finally {
      setUploading(false);
    }
  };

  const handleFileSelected = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const file of files) {
      await uploadFileDirect(file);
    }
  };

  const QUICK_REACTIONS = ['👍', '👌', '❤️', '😂', '😍'];

  const toggleReaction = async (targetEventId, emoji, myReactionEventId) => {
    if (!client || !currentRoomId || !targetEventId || !emoji) return;
    try {
      if (myReactionEventId) {
        await client.redactEvent(currentRoomId, myReactionEventId);
        addLog(t('Removed reaction {emoji}', { emoji }), 'ok');
      } else {
        await client.sendEvent(currentRoomId, 'm.reaction', {
          'm.relates_to': {
            rel_type: 'm.annotation',
            event_id: targetEventId,
            key: emoji
          }
        });
        addLog(t('Added reaction {emoji}', { emoji }), 'ok');
      }
      setTimelineVersion((v) => v + 1);
    } catch (err) {
      addLog(t('Failed to update reaction: {message}', { message: err.message }), 'err');
    }
  };

  const currentRoom = client && currentRoomId ? client.getRoom(currentRoomId) : null;
  const allTimelineEvents = currentRoom ? currentRoom.getLiveTimeline().getEvents() : [];

  // 聚合撤回、表情回应 (m.reaction / m.annotation) 与消息编辑 (m.replace)
  const redactedEventIds = new Set();
  for (const ev of allTimelineEvents) {
    if (ev.getType() === 'm.room.redaction') {
      const targetId = ev.getAssociatedId?.() || ev.event?.redacts || ev.getContent()?.redacts;
      if (targetId) redactedEventIds.add(targetId);
    }
  }

  const reactionsByEventId = {};
  const editsByEventId = {};
  const eventById = {};
  const messages = [];

  for (const ev of allTimelineEvents) {
    const evId = ev.getId();
    if (evId) eventById[evId] = ev;
    const type = ev.getType();
    const isRedacted = ev.isRedacted?.() || redactedEventIds.has(evId);

    if (type === 'm.reaction') {
      if (isRedacted) continue;
      const rel = ev.getContent()?.['m.relates_to'];
      if (rel?.rel_type === 'm.annotation' && rel.event_id && rel.key) {
        const targetId = rel.event_id;
        const emoji = rel.key;
        const sender = ev.getSender();
        if (!reactionsByEventId[targetId]) reactionsByEventId[targetId] = {};
        if (!reactionsByEventId[targetId][emoji]) {
          reactionsByEventId[targetId][emoji] = { key: emoji, senders: new Map() };
        }
        if (!reactionsByEventId[targetId][emoji].senders.has(sender)) {
          reactionsByEventId[targetId][emoji].senders.set(sender, evId);
        }
      }
      continue;
    }

    if (type === 'm.room.message' || type === 'm.room.encrypted') {
      const content = ev.getContent() || {};
      const rel = content['m.relates_to'];
      if (!isRedacted && rel?.rel_type === 'm.replace' && rel.event_id && content['m.new_content']) {
        editsByEventId[rel.event_id] = content['m.new_content'];
        continue;
      }
      messages.push(ev);
    }
  }

  // 若被引用的历史消息不在当前 liveTimeline 中，通过 /rooms/{roomId}/event/{eventId} 补拉并尝试解密
  const missingReplyIdsKey = messages
    .map((ev) => getReplyToEventId(ev))
    .filter((id) => id && !eventById[id] && !currentRoom?.findEventById?.(id) && !fetchedReplyEvents[id])
    .join(',');

  useEffect(() => {
    if (!client || !currentRoomId || !missingReplyIdsKey) return;
    const ids = [...new Set(missingReplyIdsKey.split(',').filter(Boolean))];
    for (const targetId of ids) {
      if (fetchingReplyIdsRef.current.has(targetId)) continue;
      fetchingReplyIdsRef.current.add(targetId);
      client
        .fetchRoomEvent(currentRoomId, targetId)
        .then(async (rawEv) => {
          if (!rawEv) return;
          const fetchedEv = new sdk.MatrixEvent(rawEv);
          if (fetchedEv.isEncrypted?.()) {
            await client.decryptEventIfNeeded(fetchedEv).catch(() => { });
          }
          setFetchedReplyEvents((prev) => ({ ...prev, [targetId]: fetchedEv }));
        })
        .catch(() => { })
        .finally(() => {
          fetchingReplyIdsRef.current.delete(targetId);
        });
    }
  }, [client, currentRoomId, missingReplyIdsKey]);

  const getEventPreview = (targetEv, targetId) => {
    if (!targetEv) return t('Quoted message {id}...', { id: String(targetId || '').slice(0, 12) });
    const tid = targetEv.getId?.() || targetId;
    if (targetEv.isRedacted?.() || redactedEventIds.has(tid)) {
      return t('[This message was recalled]');
    }
    if (targetEv.isDecryptionFailure?.()) {
      return t('[Unable to decrypt historical message]');
    }
    const c = editsByEventId[tid] || targetEv.getContent?.() || {};
    if (c.msgtype === 'm.image') return t('🖼 [Image] {name}', { name: c.filename || c.body || '' }).trim();
    if (c.msgtype === 'm.file') return t('📄 [File] {name}', { name: c.filename || c.body || '' }).trim();
    const rawBody = c.body || (targetEv.getType?.() === 'm.room.encrypted' ? t('[Decrypting...]') : '');
    const cleanBody = getReplyToEventId(targetEv) ? stripReplyFallback(rawBody) : rawBody;
    return cleanBody || t('[Empty message]');
  };

  const jumpToMessage = (targetEventId) => {
    if (!targetEventId) return;
    const scrolled = virtuosoScrollToRef.current?.(targetEventId);
    if (scrolled) {
      setHighlightedEventId(targetEventId);
      setTimeout(() => {
        setHighlightedEventId((cur) => (cur === targetEventId ? null : cur));
      }, 1600);
      return;
    }
    const el = document.getElementById(`msg-${targetEventId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedEventId(targetEventId);
      setTimeout(() => {
        setHighlightedEventId((cur) => (cur === targetEventId ? null : cur));
      }, 1600);
    }
  };
  jumpToMessageRef.current = jumpToMessage;

  const loadMoreHistoryForRoom = useCallback(async (roomObj) => {
    if (!client || !roomObj) return false;
    try {
      const token = roomObj.getLiveTimeline?.()?.getPaginationToken?.('b');
      if (!token) return false;
      const beforeCount = roomObj.getLiveTimeline().getEvents().length;
      await client.scrollback(roomObj, 50);
      const afterCount = roomObj.getLiveTimeline().getEvents().length;
      setTimelineVersion((v) => v + 1);
      return afterCount > beforeCount;
    } catch (_) {
      return false;
    }
  }, [client]);

  if (!client) {
    if (restoringSession) {
      return (
        <div className="login-wrap">
          <div className="login-card wc-login-card" style={{ textAlign: 'center', padding: '36px 28px' }}>
            <img src="/assets/logo.png" alt="Logo" className="wc-login-logo" />
            <h2 style={{ marginBottom: '12px' }}>Enterprise E2EE IM</h2>
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '10px', color: '#64748b', fontSize: '13px' }}>
              <Spinner size={20} intent={Intent.PRIMARY} />
              <span>{t('Restoring session securely...')}</span>
            </div>
          </div>
        </div>
      );
    }

    const savedList = Object.values(savedSessions).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));

    return (
      <div className="login-wrap">
        <form className="login-card wc-login-card" onSubmit={handleLogin}>
          <div className="wc-login-brand">
            <img src="/assets/logo.png" alt="Logo" className="wc-login-logo" />
            <h2>Enterprise E2EE IM</h2>
            <p className="wc-login-sub">{t('End-to-end encrypted enterprise messaging')}</p>
          </div>

          {savedList.length > 0 && (
            <div className="wc-saved-accounts">
              <div className="wc-saved-label">{t('Quick login')}</div>
              <div className="quick-users">
                {savedList.map((sess) => (
                  <Tag
                    key={sess.userId}
                    interactive={true}
                    size="large"
                    minimal={true}
                    intent={Intent.PRIMARY}
                    icon="user"
                    onClick={() => !loggingIn && handleResumeSession(sess)}
                    onRemove={(ev) => handleForgetSavedSession(ev, sess.userId)}
                    title={t('Device {id} ({url})', { id: sess.deviceId, url: sess.baseUrl })}
                  >
                    {sess.userId}
                  </Tag>
                ))}
              </div>
            </div>
          )}

          <FormGroup label={t('Account')} labelFor="login-user" style={{ marginBottom: '12px' }}>
            <InputGroup
              id="login-user"
              size="large"
              leftIcon="user"
              placeholder={t('Username or @user:im.local')}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
              required
            />
          </FormGroup>

          <FormGroup label={t('Password')} labelFor="login-pwd" style={{ marginBottom: '14px' }}>
            <InputGroup
              id="login-pwd"
              size="large"
              type="password"
              leftIcon="lock"
              placeholder={t('Enter login password')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </FormGroup>

          <div className="wc-login-options">
            <Checkbox
              checked={useMemoryCrypto}
              onChange={(e) => setUseMemoryCrypto(e.target.checked)}
              label={t('Incognito mode (do not save local keys)')}
              style={{ marginBottom: 0, fontSize: '12px', color: '#64748b' }}
            />
            <Button
              size="small"
              variant="minimal"
              icon="cog"
              text={t('Server')}
              onClick={() => setShowServerConfig((v) => !v)}
            />
          </div>

          <Collapse isOpen={showServerConfig}>
            <FormGroup label={t('Server URL')} labelFor="login-server" style={{ marginTop: '10px', marginBottom: '12px' }}>
              <InputGroup
                id="login-server"
                leftIcon="globe-network"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://im.company.com"
              />
            </FormGroup>
          </Collapse>

          <Button
            fill
            size="large"
            type="submit"
            intent={Intent.PRIMARY}
            loading={loggingIn}
            text={t('Log in')}
            style={{ marginTop: '14px', fontWeight: 600 }}
          />

          {loginError && (
            <Callout intent={Intent.DANGER} icon="error" compact={true} style={{ marginTop: '12px' }}>
              {loginError}
            </Callout>
          )}

          <div className="wc-login-footer">
            <span>
              <Icon icon="shield" size={12} intent={Intent.SUCCESS} /> {t('Megolm E2EE protection')}
            </span>
            {!isDesktop() && (
              <a href="/admin" className="wc-login-admin-link">{t('Admin Console')} →</a>
            )}
          </div>
        </form>
      </div>
    );
  }

  const totalUnread = Object.values(unreadMap).reduce((sum, n) => sum + (Number(n) || 0), 0);
  const effectiveNav = !isMobile && activeNav === 'me' ? 'messages' : activeNav;

  return (
    <div className={`wc-shell ${effectiveNav === 'messages' && currentRoomId ? 'mobile-in-room' : ''}`}>
      <SidebarNav
        me={me}
        profile={myProfile}
        avatarObjectUrl={avatarObjectUrl}
        syncState={syncState}
        activeNav={effectiveNav}
        onSelectNav={setActiveNav}
        totalUnread={totalUnread}
        onOpenProfile={() => {
          setProfileInitialTab('info');
          setProfileOpen(true);
        }}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenSettings={() => setLogsOpen(true)}
        onSwitchAccount={handleSwitchAccount}
      />

      {effectiveNav === 'me' ? (
        <MobileMeView
          me={me}
          profile={myProfile}
          avatarObjectUrl={avatarObjectUrl}
          syncState={syncState}
          backupVersion={backupVersion}
          onOpenProfile={() => {
            setProfileInitialTab('info');
            setProfileOpen(true);
          }}
          onOpenSecurity={() => {
            setProfileInitialTab('security');
            setProfileOpen(true);
          }}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenLogs={() => setLogsOpen(true)}
          onSwitchAccount={handleSwitchAccount}
        />
      ) : effectiveNav === 'contacts' ? (
        <ContactsView
          directory={directory}
          baseUrl={baseUrl}
          accessToken={me?.accessToken}
          onStartDM={startEncryptedDM}
          onOpenCreateGroup={() => setCreateGroupOpen(true)}
        />
      ) : (
        <div className="wc-messages-layout">
          <ConversationList
            client={client}
            rooms={rooms}
            invites={invites}
            currentRoomId={currentRoomId}
            unreadMap={unreadMap}
            pinnedRoomIds={pinnedRoomIds}
            mutedRoomIds={mutedRoomIds}
            drafts={drafts}
            onOpenRoom={openRoom}
            onAcceptInvite={acceptInvite}
            onOpenCreateGroup={() => setCreateGroupOpen(true)}
          />

          <ChatPanel
            client={client}
            me={me}
            baseUrl={baseUrl}
            myProfile={myProfile}
            avatarObjectUrl={avatarObjectUrl}
            directory={directory}
            currentRoom={currentRoom}
            messages={messages}
            outboxItems={currentRoom ? (outboxByRoom[currentRoom.roomId] || []) : []}
            redactedEventIds={redactedEventIds}
            editsByEventId={editsByEventId}
            reactionsByEventId={reactionsByEventId}
            eventById={eventById}
            fetchedReplyEvents={fetchedReplyEvents}
            highlightedEventId={highlightedEventId}
            roomE2eeHint={roomE2eeHint}
            replyingTo={replyingTo}
            editingEvent={editingEvent}
            inputText={inputText}
            uploading={uploading}
            fileInputRef={fileInputRef}
            isPinned={currentRoom ? pinnedRoomIds.has(currentRoom.roomId) : false}
            isMuted={currentRoom ? mutedRoomIds.has(currentRoom.roomId) : false}
            drawerOpen={drawerOpen}
            quickReactions={QUICK_REACTIONS}
            formatFileSize={formatFileSize}
            getReplyToEventId={getReplyToEventId}
            stripReplyFallback={stripReplyFallback}
            getEventPreview={getEventPreview}
            renderMediaAttachment={(content) => (
              <MediaAttachment
                content={content}
                baseUrl={baseUrl}
                accessToken={me.accessToken}
                userId={me.userId}
              />
            )}
            onRegisterScrollToEvent={(fn) => {
              virtuosoScrollToRef.current = fn;
            }}
            onLoadMoreHistory={loadMoreHistoryForRoom}
            onBackToList={() => {
              setDrawerOpen(false);
              setCurrentRoomId(null);
            }}
            onTogglePin={() => currentRoom && togglePinRoom(currentRoom.roomId)}
            onToggleMute={() => currentRoom && toggleMuteRoom(currentRoom.roomId)}
            onToggleDrawer={() => setDrawerOpen((v) => !v)}
            onSetReplyingTo={(r) => {
              setEditingEvent(null);
              setReplyingTo(r);
            }}
            onStartEdit={(eventId, body) => {
              setReplyingTo(null);
              setEditingEvent({ roomId: currentRoom.roomId, eventId, originalBody: body });
              setInputText(body);
            }}
            onCancelEdit={() => {
              setEditingEvent(null);
              setInputText('');
            }}
            onRedactMessage={redactMessage}
            onToggleReaction={toggleReaction}
            onJumpToMessage={jumpToMessage}
            onFlushOutbox={flushOutboxForRoom}
            onRemoveOutboxItem={removeOutboxItem}
            onRefreshE2eeHint={(rid) => refreshCurrentRoomE2eeHint(client, rid, { force: true })}
            onInputChange={(val) => {
              setInputText(val);
              if (currentRoomId) {
                setDrafts((prev) => ({ ...prev, [currentRoomId]: val }));
              }
            }}
            onSendMessage={sendMessage}
            onFileSelected={handleFileSelected}
            onUploadFileDirect={uploadFileDirect}
          />

          {drawerOpen && currentRoom && (
            <RoomDrawer
              room={currentRoom}
              me={me}
              directory={directory}
              isPinned={pinnedRoomIds.has(currentRoom.roomId)}
              isMuted={mutedRoomIds.has(currentRoom.roomId)}
              onTogglePin={() => togglePinRoom(currentRoom.roomId)}
              onToggleMute={() => toggleMuteRoom(currentRoom.roomId)}
              onInviteUser={inviteMemberToRoom}
              onKickUser={kickMember}
              onLeaveRoom={leaveCurrentRoom}
              onClose={() => setDrawerOpen(false)}
            />
          )}
        </div>
      )}

      {logsOpen && (
        <LogModal
          logs={logs}
          onClearLogs={() => setLogs([])}
          onClose={() => setLogsOpen(false)}
        />
      )}

      {profileOpen && (
        <ProfileModal
          me={me}
          baseUrl={baseUrl}
          profile={myProfile}
          avatarObjectUrl={avatarObjectUrl}
          syncState={syncState}
          backupVersion={backupVersion}
          backupBusy={backupBusy}
          notificationsEnabled={notificationsEnabled}
          onToggleNotifications={async (val) => {
            const next = await persistNotificationsEnabled(val);
            setNotificationsEnabled(next);
          }}
          onSetupKeyBackup={handleSetupKeyBackup}
          onOpenRestoreKey={() => {
            setProfileOpen(false);
            setModalMode('restore-key');
          }}
          onProfileUpdated={(next) => setMyProfile(next)}
          onLogout={() => {
            setProfileOpen(false);
            setLogoutConfirmOpen(true);
          }}
          initialTab={profileInitialTab}
          onLog={addLog}
          onClose={() => setProfileOpen(false)}
        />
      )}

      {searchOpen && (
        <SearchModal
          userId={me.userId}
          rooms={rooms}
          currentRoomId={currentRoomId}
          onSelectResult={(roomId, eventId) => {
            openRoom(roomId);
            if (eventId) {
              setTimeout(() => jumpToMessageRef.current?.(eventId), 150);
            }
          }}
          onClose={() => setSearchOpen(false)}
        />
      )}

      {createGroupOpen && (
        <CreateGroupModal
          directory={directory}
          onClose={() => setCreateGroupOpen(false)}
          onConfirm={createEncryptedGroup}
        />
      )}

      {modalMode === 'prompt-setup-backup' && (
        <Dialog
          isOpen
          onClose={() => {
            try {
              sessionStorage.setItem(`im_backup_prompt_dismissed_${me?.userId || ''}`, '1');
            } catch (_) { }
            setModalMode(null);
          }}
          title={t('Enable End-to-End Encrypted Key Backup')}
          icon="shield"
          style={{ width: '440px', maxWidth: '92vw' }}
        >
          <DialogBody>
            <Callout intent={Intent.WARNING} icon="warning-sign" style={{ marginBottom: '12px' }}>
              {t('Key backup is not enabled on the server for the current account.')}
            </Callout>
            <div>
              <p className="wc-prof-backup-desc">
{t('End-to-end encrypted messages are only decrypted on your device. Replacing devices, clearing local data, or logging out loses the session keys stored locally, making historical messages undecryptable. Enabling backup safely escrows session keys to the server so you can restore all history when logging in on a new device.')}
              </p>

              <div className="wc-prof-backup-points">
                <div className="wc-prof-backup-point">
                  <Icon icon="lock" size={14} intent={Intent.SUCCESS} />
                  <span>{t('Keys are first encrypted locally with your recovery key; the server only stores ciphertext and cannot read chat content.')}</span>
                </div>
                <div className="wc-prof-backup-point">
                  <Icon icon="key" size={14} intent={Intent.WARNING} />
                  <span>{t('The recovery key is the only credential to unlock your backup; the server never stores it in plaintext. Keep it offline and do not share it with anyone!')}</span>
                </div>
              </div>
            </div>
          </DialogBody>
          <DialogFooter
            actions={
              <>
                <Button
                  text={t('Not now')}
                  onClick={() => {
                    try {
                      sessionStorage.setItem(`im_backup_prompt_dismissed_${me?.userId || ''}`, '1');
                    } catch (_) { }
                    setModalMode(null);
                  }}
                />
                <Button
                  intent={Intent.PRIMARY}
                  icon="shield"
                  loading={backupBusy}
                  text={t('Enable Backup Now')}
                  onClick={handleSetupKeyBackup}
                />
              </>
            }
          />
        </Dialog>
      )}

      {modalMode === 'prompt-restore-backup' && (
        <Dialog
          isOpen
          onClose={() => {
            try {
              sessionStorage.setItem(`im_backup_prompt_dismissed_${me?.userId || ''}`, '1');
            } catch (_) { }
            setModalMode(null);
          }}
          title={t('Restore Historical Encrypted Message Keys')}
          icon="key"
          style={{ width: '440px', maxWidth: '92vw' }}
        >
          <DialogBody>
            <Callout intent={Intent.PRIMARY} icon="info-sign" style={{ marginBottom: '12px' }}>
              {t('A key backup exists on the server for your account, but this new device has not unlocked it yet.')}
            </Callout>
            <p style={{ fontSize: '13px', lineHeight: 1.6, color: '#374151', margin: 0 }}>
              {t('Enter your previously saved recovery key to fetch historical session keys from the server and automatically decrypt your message history.')}
            </p>
          </DialogBody>
          <DialogFooter
            actions={
              <>
                <Button
                  text={t('Later')}
                  onClick={() => {
                    try {
                      sessionStorage.setItem(`im_backup_prompt_dismissed_${me?.userId || ''}`, '1');
                    } catch (_) { }
                    setModalMode(null);
                  }}
                />
                <Button
                  intent={Intent.PRIMARY}
                  icon="key"
                  text={t('Enter Recovery Key Now')}
                  onClick={() => setModalMode('restore-key')}
                />
              </>
            }
          />
        </Dialog>
      )}

      <Alert
        isOpen={logoutConfirmOpen}
        intent={Intent.DANGER}
        icon="warning-sign"
        cancelButtonText={t('Cancel')}
        confirmButtonText={backupVersion ? t('Confirm Logout & Clear') : t('Logout & Clear Anyway')}
        loading={loggingOut}
        canEscapeKeyCancel={!loggingOut}
        canOutsideClickCancel={!loggingOut}
        onCancel={() => setLogoutConfirmOpen(false)}
        onConfirm={async () => {
          setLoggingOut(true);
          try {
            await handleLogout();
          } finally {
            setLoggingOut(false);
          }
        }}
        style={{width: '460px', maxWidth: '500px'}}
      >
        <p style={{ fontWeight: 600, fontSize: '14px', marginBottom: '8px' }}>
          {t('Confirm logging out of the current account ({id})?', { id: me?.userId })}
        </p>
        <p style={{ fontSize: '14px', color: '#4b5563', lineHeight: 1.55, marginBottom: '10px' }}>
          {t('This is a high-risk cleanup operation. Proceeding will:')}
        </p>
        <ul style={{ fontSize: '13px', color: '#374151', lineHeight: 1.6, paddingLeft: '18px', marginBottom: '12px' }}>
          <li>{t('Sign out the current device session and revoke the local access token;')}</li>
          <li>{t('Clear the local sync cache, ')}<strong>{t('E2EE key store')}</strong>{t(' and ')}<strong>{t('offline message search index')}</strong>{t(' for this account;')}</li>
          <li>{t('To keep local data for passwordless switching later, click the "⇄ Switch" button in the left sidebar.')}</li>
        </ul>
        {backupVersion ? (
          <Callout intent={Intent.WARNING} icon="shield">
            {t('Server-side key backup is enabled (v{version}). Make sure you have safely saved your ', { version: backupVersion })}<strong>{t('recovery key')}</strong>{t('; otherwise you will still not be able to decrypt history after logging in again.')}
          </Callout>
        ) : (
          <Callout intent={Intent.DANGER} icon="error">
            <div>
              <strong>{t('Warning: server-side key backup is not enabled for this account!')}</strong>
              {t('Logging out directly will permanently lose the decryption keys for your local encrypted message history.')}
            </div>
            <Button
              size="small"
              intent={Intent.PRIMARY}
              icon="shield"
              text={t('Enable Key Backup First')}
              style={{ marginTop: '8px' }}
              onClick={() => {
                setLogoutConfirmOpen(false);
                setProfileInitialTab('security');
                setProfileOpen(true);
              }}
            />
          </Callout>
        )}
      </Alert>

      {/* Recovery Key Modal */}
      {modalMode === 'show-key' && (
        <Dialog
          isOpen
          onClose={() => {
            setRecoveryCopied(false);
            setModalMode(null);
          }}
          title={t('Save Your Recovery Key')}
          icon="key"
          style={{ width: '460px', maxWidth: '92vw' }}
        >
          <DialogBody>
            <Callout intent={Intent.WARNING} icon="warning-sign" style={{ marginBottom: '12px' }}>
              <div>
                <p>{t('After switching devices or clearing the local cache, you will need this key to decrypt historical encrypted messages. The server does not store this plaintext key.')}</p>
                <div>{t('Save this recovery key in a safe place and do not share it with anyone!')}</div>
              </div>
            </Callout>
            <div className="recovery-key-box">{generatedRecoveryKey}</div>
            {recoveryCopied && (
              <Callout intent={Intent.SUCCESS} icon="tick" compact={true} style={{ marginTop: '10px' }}>
                {t('Recovery key copied to clipboard; save it safely!')}
              </Callout>
            )}
          </DialogBody>
          <DialogFooter
            actions={
              <>
                <Button
                  intent={recoveryCopied ? Intent.SUCCESS : Intent.PRIMARY}
                  icon={recoveryCopied ? 'tick' : 'clipboard'}
                  text={recoveryCopied ? t('Copied') : t('Copy Key')}
                  disabled={recoveryCopied}
                  onClick={async () => {
                    try {
                      await copyText(generatedRecoveryKey)
                    } catch (_) {
                      // Fallback for restricted contexts
                    }
                    setRecoveryCopied(true);
                    addLog(t('Recovery key copied to clipboard'), 'ok');
                    setTimeout(() => setRecoveryCopied(false), 3000);
                  }}
                />
                <Button
                  icon="tick"
                  text={t('I Have Saved It')}
                  onClick={() => {
                    setRecoveryCopied(false);
                    setModalMode(null);
                  }}
                />
              </>
            }
          />
        </Dialog>
      )}

      {modalMode === 'restore-key' && (
        <Dialog
          isOpen
          onClose={() => setModalMode(null)}
          title={t('Enter Recovery Key')}
          icon="key"
          style={{ width: '460px', maxWidth: '92vw' }}
        >
          <form onSubmit={handleRestoreKeyBackup}>
            <DialogBody>
              <Callout compact={true} intent={Intent.PRIMARY} icon="info-sign" style={{ marginBottom: '12px' }}>
                {t('Enter your previously saved recovery key to fetch historical session keys from the server and automatically decrypt your message history.')}
              </Callout>
              <TextArea
                fill
                rows={3}
                placeholder={t('e.g. EsTc xxxx xxxx ...')}
                value={restoreKeyInput}
                onChange={(e) => setRestoreKeyInput(e.target.value)}
                autoFocus
              />
            </DialogBody>
            <DialogFooter
              actions={
                <>
                  <Button text={t('Cancel')} onClick={() => setModalMode(null)} />
                  <Button
                    type="submit"
                    intent={Intent.PRIMARY}
                    loading={backupBusy}
                    text={t('Confirm Restore')}
                  />
                </>
              }
            />
          </form>
        </Dialog>
      )}
    </div>
  );
}
