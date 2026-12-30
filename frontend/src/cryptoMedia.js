/**
 * Matrix v2 E2EE 附件加解密工具 (AES-256-CTR + SHA-256)
 * 符合 Matrix Client-Server Spec EncryptedFile (v2) 规范
 */
import { translate } from './l10n';

function toUnpaddedBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/=+$/, '');
}

function fromBase64(b64) {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function encryptAttachment(file) {
  const plainBuf = await file.arrayBuffer();
  const key = await crypto.subtle.generateKey(
    { name: 'AES-CTR', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );

  // Matrix 规范：16 字节 IV，前 8 字节随机，后 8 字节清零作为 64-bit 计数器
  const iv = new Uint8Array(16);
  crypto.getRandomValues(iv.subarray(0, 8));

  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-CTR', counter: iv, length: 64 },
    key,
    plainBuf
  );

  const hashBuf = await crypto.subtle.digest('SHA-256', cipherBuf);
  const jwk = await crypto.subtle.exportKey('jwk', key);

  return {
    cipherBlob: new Blob([cipherBuf], { type: 'application/octet-stream' }),
    fileMeta: {
      v: 'v2',
      key: jwk,
      iv: toUnpaddedBase64(iv),
      hashes: {
        sha256: toUnpaddedBase64(new Uint8Array(hashBuf))
      }
    }
  };
}

export async function decryptAttachment(cipherBuf, fileMeta) {
  const hashBuf = await crypto.subtle.digest('SHA-256', cipherBuf);
  const actualHash = toUnpaddedBase64(new Uint8Array(hashBuf));
  if (!fileMeta?.hashes?.sha256 || actualHash !== fileMeta.hashes.sha256) {
    throw new Error(translate('Attachment SHA-256 verification failed; ciphertext may be corrupted or missing integrity check'));
  }

  const key = await crypto.subtle.importKey(
    'jwk',
    fileMeta.key,
    { name: 'AES-CTR' },
    false,
    ['decrypt']
  );
  const iv = fromBase64(fileMeta.iv);
  return crypto.subtle.decrypt(
    { name: 'AES-CTR', counter: iv, length: 64 },
    key,
    cipherBuf
  );
}

export function mxcToDownloadUrl(baseUrl, mxcUrl) {
  if (!mxcUrl || !mxcUrl.startsWith('mxc://')) return null;
  const rest = mxcUrl.slice(6);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0) return null;
  const server = encodeURIComponent(rest.slice(0, slashIdx));
  const mediaId = encodeURIComponent(rest.slice(slashIdx + 1));
  return `${baseUrl.replace(/\/$/, '')}/_matrix/client/v1/media/download/${server}/${mediaId}`;
}

export function formatFileSize(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function readImageDimensions(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({});
    };
    img.src = url;
  });
}
