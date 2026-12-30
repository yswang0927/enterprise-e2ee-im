import { translate } from '../l10n';

const ADMIN_SESSION_KEY = 'im_admin_session_v1';

export class AdminApiError extends Error {
  constructor(message, { status = 0, errcode = 'M_UNKNOWN', retryAfterMs = null } = {}) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
    this.errcode = errcode;
    this.retryAfterMs = retryAfterMs;
  }
}

export function loadAdminSession() {
  try {
    const raw = sessionStorage.getItem(ADMIN_SESSION_KEY) || localStorage.getItem(ADMIN_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.accessToken || !parsed.userId) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

export function saveAdminSession(session) {
  try {
    const raw = JSON.stringify({
      userId: session.userId,
      deviceId: session.deviceId,
      accessToken: session.accessToken,
      savedAt: Date.now()
    });
    sessionStorage.setItem(ADMIN_SESSION_KEY, raw);
    localStorage.setItem(ADMIN_SESSION_KEY, raw);
  } catch (_) {}
}

export function clearAdminSession() {
  try {
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    localStorage.removeItem(ADMIN_SESSION_KEY);
  } catch (_) {}
}

async function request(path, { method = 'GET', token = null, body = null } = {}) {
  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
  }

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined
    });
  } catch (networkErr) {
    throw new AdminApiError(translate('Cannot connect to server: {reason}', { reason: networkErr.message || translate('Network error') }), {
      status: 0,
      errcode: 'M_NETWORK_ERROR'
    });
  }

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = { error: text };
    }
  }

  if (!res.ok) {
    throw new AdminApiError(data?.error || translate('Request failed (HTTP {status})', { status: res.status }), {
      status: res.status,
      errcode: data?.errcode || 'M_UNKNOWN',
      retryAfterMs: data?.retry_after_ms ?? null
    });
  }

  return data || {};
}

function buildQuery(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') {
      sp.set(k, String(v));
    }
  }
  const q = sp.toString();
  return q ? `?${q}` : '';
}

export const adminApi = {
  getBootstrapStatus() {
    return request('/_matrix/admin/v1/bootstrap/status');
  },

  bootstrapAdmin({ username, password, confirmPassword, displayName, department }) {
    return request('/_matrix/admin/v1/bootstrap', {
      method: 'POST',
      body: {
        username,
        password,
        confirm_password: confirmPassword,
        display_name: displayName,
        department
      }
    });
  },

  loginPassword({ username, password }) {
    return request('/_matrix/client/v3/login', {
      method: 'POST',
      body: {
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: username },
        password,
        initial_device_display_name: 'Enterprise Admin Console'
      }
    });
  },

  logout(token) {
    return request('/_matrix/client/v3/logout', {
      method: 'POST',
      token,
      body: {}
    });
  },

  getAdminMe(token) {
    return request('/_matrix/admin/v1/me', { token });
  },

  getOverview(token) {
    return request('/_matrix/admin/v1/overview', { token });
  },

  listUsers(token, { search, disabled, role, limit = 20, offset = 0 } = {}) {
    return request(`/_matrix/admin/v1/users${buildQuery({ search, disabled, role, limit, offset })}`, { token });
  },

  createUser(token, { username, password, displayName, department, role }) {
    return request('/_matrix/admin/v1/users', {
      method: 'POST',
      token,
      body: {
        username,
        password,
        display_name: displayName,
        department,
        role
      }
    });
  },

  updateUser(token, userId, { displayName, department, role, disabled }) {
    return request(`/_matrix/admin/v1/users/${encodeURIComponent(userId)}`, {
      method: 'PUT',
      token,
      body: {
        display_name: displayName,
        department,
        role,
        disabled
      }
    });
  },

  resetPassword(token, userId, { newPassword, logoutDevices = true }) {
    return request(`/_matrix/admin/v1/users/${encodeURIComponent(userId)}/reset-password`, {
      method: 'POST',
      token,
      body: {
        new_password: newPassword,
        logout_devices: logoutDevices
      }
    });
  },

  unlockUser(token, userId) {
    return request(`/_matrix/admin/v1/users/${encodeURIComponent(userId)}/unlock`, {
      method: 'POST',
      token,
      body: {}
    });
  },

  getUserDevices(token, userId) {
    return request(`/_matrix/admin/v1/users/${encodeURIComponent(userId)}/devices`, { token });
  },

  revokeUserDevice(token, userId, deviceId) {
    return request(
      `/_matrix/admin/v1/users/${encodeURIComponent(userId)}/devices/${encodeURIComponent(deviceId)}`,
      { method: 'DELETE', token }
    );
  },

  listRooms(token, { search, isDirect, limit = 20, offset = 0 } = {}) {
    return request(`/_matrix/admin/v1/rooms${buildQuery({ search, is_direct: isDirect, limit, offset })}`, { token });
  },

  listAuditLogs(token, { actor, action, target, outcome, sinceTs, untilTs, limit = 25, offset = 0 } = {}) {
    return request(
      `/_matrix/admin/v1/audit-logs${buildQuery({
        actor,
        action,
        target,
        outcome,
        since_ts: sinceTs,
        until_ts: untilTs,
        limit,
        offset
      })}`,
      { token }
    );
  }
};
