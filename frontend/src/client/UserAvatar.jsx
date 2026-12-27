import React, { useState, useEffect } from 'react';
import { mxcToDownloadUrl } from '../cryptoMedia.js';

// Module-level bounded cache: `${baseUrl}|${mxcUrl}` -> objectUrl | null
const MAX_AVATAR_CACHE = 200;
const avatarBlobCache = new Map();
const avatarInflight = new Map();

function setBoundedAvatarCache(key, url) {
  if (avatarBlobCache.size >= MAX_AVATAR_CACHE && !avatarBlobCache.has(key)) {
    const oldestKey = avatarBlobCache.keys().next().value;
    const oldestUrl = avatarBlobCache.get(oldestKey);
    avatarBlobCache.delete(oldestKey);
    if (oldestUrl) {
      try {
        URL.revokeObjectURL(oldestUrl);
      } catch (_) {}
    }
  }
  avatarBlobCache.set(key, url);
}

function fetchAvatarBlobUrl(baseUrl, mxcUrl, accessToken) {
  const cacheKey = `${baseUrl}|${mxcUrl}`;
  if (avatarBlobCache.has(cacheKey)) {
    return Promise.resolve(avatarBlobCache.get(cacheKey));
  }
  if (avatarInflight.has(cacheKey)) {
    return avatarInflight.get(cacheKey);
  }
  const httpUrl = mxcToDownloadUrl(baseUrl, mxcUrl);
  if (!httpUrl || !accessToken) {
    return Promise.resolve(null);
  }
  const req = fetch(httpUrl, {
    headers: { Authorization: `Bearer ${accessToken}` }
  })
    .then((res) => (res.ok ? res.blob() : null))
    .then((blob) => {
      if (!blob) return null;
      const objUrl = URL.createObjectURL(blob);
      setBoundedAvatarCache(cacheKey, objUrl);
      return objUrl;
    })
    .catch(() => null)
    .finally(() => {
      avatarInflight.delete(cacheKey);
    });

  avatarInflight.set(cacheKey, req);
  return req;
}

export function getLastCharAvatar(displayName, fallbackId) {
  const raw = (displayName || '').trim() || (fallbackId || '').replace(/^@/, '').split(':')[0] || '?';
  const chars = Array.from(raw);
  return chars.length > 0 ? chars[chars.length - 1].toUpperCase() : '?';
}

export default function UserAvatar({
  userId,
  displayName,
  mxcUrl,
  preloadedUrl,
  baseUrl,
  accessToken,
  size = 36,
  className = ''
}) {
  const [imgUrl, setImgUrl] = useState(() => {
    if (preloadedUrl) return preloadedUrl;
    if (mxcUrl && baseUrl) {
      return avatarBlobCache.get(`${baseUrl}|${mxcUrl}`) || null;
    }
    return null;
  });

  useEffect(() => {
    if (preloadedUrl) {
      setImgUrl(preloadedUrl);
      return;
    }
    if (!mxcUrl || !baseUrl || !accessToken) {
      setImgUrl(null);
      return;
    }
    let active = true;
    fetchAvatarBlobUrl(baseUrl, mxcUrl, accessToken).then((url) => {
      if (active) setImgUrl(url);
    });
    return () => {
      active = false;
    };
  }, [preloadedUrl, mxcUrl, baseUrl, accessToken]);

  const fallbackChar = getLastCharAvatar(displayName, userId);

  return (
    <div
      className={`wc-msg-avatar ${className}`}
      style={{ width: `${size}px`, height: `${size}px` }}
      title={displayName || userId}
    >
      {imgUrl ? <img src={imgUrl} alt={fallbackChar} /> : <span>{fallbackChar}</span>}
    </div>
  );
}
