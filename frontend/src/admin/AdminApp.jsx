import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Alert,
  Alignment,
  Button,
  ButtonGroup,
  Callout,
  Card,
  Dialog,
  DialogBody,
  DialogFooter,
  Divider,
  Drawer,
  DrawerSize,
  Elevation,
  FormGroup,
  HTMLSelect,
  HTMLTable,
  Icon,
  InputGroup,
  Intent,
  Navbar,
  NavbarDivider,
  NavbarGroup,
  NavbarHeading,
  NonIdealState,
  OverlayToaster,
  Position,
  Spinner,
  Switch,
  Tab,
  Tabs,
  Tag
} from '@blueprintjs/core';
import {
  adminApi,
  loadAdminSession,
  saveAdminSession,
  clearAdminSession
} from './api.js';
import { useL10n } from '../l10n';

const USERNAME_REGEX = /^[a-z0-9._=-]{3,64}$/;

function getAuditActionOptions(t) {
  return [
  { value: '', label: t('All actions') },
  { value: 'ADMIN_BOOTSTRAP', label: t('Initialize admin (ADMIN_BOOTSTRAP)') },
  { value: 'LOGIN_SUCCESS', label: t('Login succeeded (LOGIN_SUCCESS)') },
  { value: 'LOGIN_FAILED', label: t('Login failed (LOGIN_FAILED)') },
  { value: 'LOGIN_LOCKED', label: t('Brute-force lock (LOGIN_LOCKED)') },
  { value: 'LOGIN_RATE_LIMITED', label: t('IP rate limited (LOGIN_RATE_LIMITED)') },
  { value: 'LOGOUT', label: t('Logout (LOGOUT)') },
  { value: 'LOGOUT_ALL', label: t('Logout all devices (LOGOUT_ALL)') },
  { value: 'REGISTER', label: t('Self registration (REGISTER)') },
  { value: 'PASSWORD_CHANGE', label: t('User password change (PASSWORD_CHANGE)') },
  { value: 'ACCOUNT_DEACTIVATE', label: t('Account deactivation (ACCOUNT_DEACTIVATE)') },
  { value: 'DEVICE_DELETE', label: t('Device deleted (DEVICE_DELETE)') },
  { value: 'CROSS_SIGNING_UPLOAD', label: t('Cross-signing upload (CROSS_SIGNING_UPLOAD)') },
  { value: 'ROOM_KICK', label: t('Member removed (ROOM_KICK)') },
  { value: 'ROOM_STATE_UPDATE', label: t('Sensitive state update (ROOM_STATE_UPDATE)') },
  { value: 'EVENT_REDACT', label: t('Message redacted (EVENT_REDACT)') },
  { value: 'ADMIN_ACCESS_DENIED', label: t('Admin access denied (ADMIN_ACCESS_DENIED)') },
  { value: 'ADMIN_USER_CREATE', label: t('Admin user created (ADMIN_USER_CREATE)') },
  { value: 'ADMIN_USER_UPDATE', label: t('Admin user updated (ADMIN_USER_UPDATE)') },
  { value: 'ADMIN_PASSWORD_RESET', label: t('Admin password reset (ADMIN_PASSWORD_RESET)') },
  { value: 'ADMIN_USER_UNLOCK', label: t('Admin user unlocked (ADMIN_USER_UNLOCK)') },
  { value: 'ADMIN_DEVICE_REVOKE', label: t('Admin device revoked (ADMIN_DEVICE_REVOKE)') }
  ];
}

function formatDateTime(ts, lang) {
  if (!ts) return '-';
  try {
    return new Date(Number(ts)).toLocaleString(lang, { hour12: false });
  } catch (_) {
    return String(ts);
  }
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatRemainingMs(ms, t) {
  const sec = Math.ceil(Number(ms || 0) / 1000);
  if (sec < 60) return t('{count} seconds', { count: sec });
  return t('{count} minutes', { count: Math.ceil(sec / 60) });
}

function outcomeIntent(outcome) {
  if (outcome === 'SUCCESS') return Intent.SUCCESS;
  if (outcome === 'DENIED') return Intent.WARNING;
  if (outcome === 'FAILED') return Intent.DANGER;
  return Intent.NONE;
}

function replaceAdminUrl(path) {
  try {
    if (window.location.pathname !== path) {
      window.history.replaceState(null, '', path);
    }
  } catch (_) { }
}

// ==================== Initial Admin Setup Page (/admin/setup) ====================

function SetupPage({ bootstrapInfo, onSetupComplete }) {
  const { t } = useL10n();
  const serverName = bootstrapInfo?.server_name || 'im.local';
  const minPwdLen = bootstrapInfo?.password_min_length || 6;

  const [username, setUsername] = useState('admin');
  const [displayName, setDisplayName] = useState(t('System Administrator'));
  const [department, setDepartment] = useState(t('Security & Operations'));
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const cleanUser = username.trim().toLowerCase();
  const usernameValid = USERNAME_REGEX.test(cleanUser);
  const passwordValid = password.length >= minPwdLen;
  const confirmMatches = password.length > 0 && password === confirmPassword;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!usernameValid) {
      setError(t('Admin username must be 3-64 lowercase letters, digits, or . _ = -'));
      return;
    }
    if (!passwordValid) {
      setError(t('Password must be at least {min} characters', { min: minPwdLen }));
      return;
    }
    if (!confirmMatches) {
      setError(t('The two passwords do not match'));
      return;
    }

    setSubmitting(true);
    try {
      const res = await adminApi.bootstrapAdmin({
        username: cleanUser,
        password,
        confirmPassword,
        displayName: displayName.trim() || t('System Administrator'),
        department: department.trim()
      });
      onSetupComplete(res.username || cleanUser);
    } catch (err) {
      setError(err.message || t('Failed to initialize admin account'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="admin-auth-shell">
      <Card elevation={Elevation.THREE} className="admin-auth-card">
        <div className="admin-auth-header">
          <img src="/assets/logo.png" alt="Logo" className="admin-auth-logo" />
          <div>
            <h1 className="admin-auth-title">{t('Initialize System Administrator')}</h1>
            <p className="admin-auth-subtitle">{t('First deployment guide · Homeserver: {serverName}', { serverName })}</p>
          </div>
        </div>

        <Callout intent={Intent.PRIMARY} icon="info-sign" style={{ marginBottom: '16px', fontSize: '12px' }}>
          {t('No admin account has been configured yet. Create the first enterprise super admin account; after creation you will be redirected to the /admin login page.')}
        </Callout>

        {error && (
          <Callout intent={Intent.DANGER} icon="error" style={{ marginBottom: '14px', fontSize: '13px' }}>
            {error}
          </Callout>
        )}

        <form onSubmit={handleSubmit}>
          <FormGroup
            label={t('Admin Username')}
            labelInfo={t('(required)')}
            helperText={
              cleanUser
                ? t('Matrix ID will be @{user}:{server}', { user: cleanUser, server: serverName })
                : t('3-64 lowercase letters, digits, or . _ = -')
            }
            intent={cleanUser && !usernameValid ? Intent.DANGER : Intent.NONE}
          >
            <InputGroup
              leftIcon="user"
              placeholder={t('e.g. admin')}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
            />
          </FormGroup>

          <FormGroup label={t('Display Name')} labelInfo={t('(optional)')}>
            <InputGroup
              leftIcon="id-number"
              placeholder={t('System Administrator')}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </FormGroup>

          <FormGroup label={t('Department')} labelInfo={t('(optional)')}>
            <InputGroup
              leftIcon="office"
              placeholder={t('e.g. Security & Operations')}
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
            />
          </FormGroup>

          <FormGroup
            label={t('Password')}
            labelInfo={t('(at least {min} characters)', { min: minPwdLen })}
            intent={password && !passwordValid ? Intent.WARNING : Intent.NONE}
          >
            <InputGroup
              leftIcon="lock"
              type="password"
              placeholder={t('Enter at least {min} characters', { min: minPwdLen })}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </FormGroup>

          <FormGroup
            label={t('Confirm Password')}
            labelInfo={t('(required)')}
            helperText={confirmPassword && !confirmMatches ? t('The two passwords do not match') : undefined}
            intent={confirmPassword && !confirmMatches ? Intent.DANGER : Intent.NONE}
          >
            <InputGroup
              leftIcon="lock"
              type="password"
              placeholder={t('Enter password again')}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </FormGroup>

          <Button
            type="submit"
            intent={Intent.PRIMARY}
            fill
            size="large"
            loading={submitting}
            icon="endorsed"
            text={t('Create Admin Account')}
          />
        </form>

        <div className="admin-auth-footer">
          <span>{t('This setup can only be run once')}</span>
          <a href="/">{t('Back to IM Client')}</a>
        </div>
      </Card>
    </div>
  );
}

// ==================== Admin Login Page (/admin) ====================

function LoginPage({ bootstrapInfo, initialUsername, bannerMessage, onLoginSuccess }) {
  const { t } = useL10n();
  const serverName = bootstrapInfo?.server_name || 'im.local';
  const [username, setUsername] = useState(initialUsername || '');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (initialUsername) {
      setUsername(initialUsername);
    }
  }, [initialUsername]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const cleanUser = username.trim();
    if (!cleanUser || !password) {
      setError(t('Please enter admin username and password'));
      return;
    }

    setSubmitting(true);
    try {
      const loginRes = await adminApi.loginPassword({ username: cleanUser, password });
      try {
        const profile = await adminApi.getAdminMe(loginRes.access_token);
        const session = {
          userId: loginRes.user_id,
          deviceId: loginRes.device_id,
          accessToken: loginRes.access_token
        };
        saveAdminSession(session);
        onLoginSuccess(session, profile);
      } catch (meErr) {
        // Non-admin account: revoke the issued token immediately so no unused device lingers
        adminApi.logout(loginRes.access_token).catch(() => { });
        if (meErr.status === 403) {
          setError(t('This account lacks ADMIN privileges; login denied and recorded in the security audit'));
        } else {
          setError(meErr.message || t('Failed to verify admin identity'));
        }
      }
    } catch (err) {
      if (err.status === 429 && err.retryAfterMs) {
        setError(t('Rate limited or locked after failed attempts; retry in {time}', { time: formatRemainingMs(err.retryAfterMs, t) }));
      } else {
        setError(err.message || t('Login failed'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="admin-auth-shell">
      <Card elevation={Elevation.THREE} className="admin-auth-card">
        <div className="admin-auth-header">
          <img src="/assets/logo.png" alt="Logo" className="admin-auth-logo" />
          <div>
            <h1 className="admin-auth-title">{t('Enterprise IM Admin Console')}</h1>
            <p className="admin-auth-subtitle">{t('Requires ADMIN role · Homeserver: {serverName}', { serverName })}</p>
          </div>
        </div>

        {bannerMessage && (
          <Callout intent={Intent.SUCCESS} icon="tick-circle" compact={true} style={{ marginBottom: '14px', fontSize: '13px' }}>
            {bannerMessage}
          </Callout>
        )}

        {error && (
          <Callout intent={Intent.DANGER} icon="error" compact={true} style={{ marginBottom: '14px', fontSize: '13px' }}>
            {error}
          </Callout>
        )}

        <form onSubmit={handleSubmit}>
          <FormGroup label={t('Admin Username')}>
            <InputGroup
              leftIcon="user"
              placeholder={t('Enter username or @user:{server}', { server: serverName })}
              size="large"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
            />
          </FormGroup>

          <FormGroup label={t('Password')}>
            <InputGroup
              leftIcon="lock"
              type="password"
              placeholder={t('Enter password')}
              size="large"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </FormGroup>

          <Button
            type="submit"
            intent={Intent.PRIMARY}
            fill
            size="large"
            loading={submitting}
            icon="log-in"
            text={t('Log in to Admin Console')}
          />
        </form>

        <div className="admin-auth-footer">
          <span>{t('All admin requests are protected by Bearer auth and auditing')}</span>
          <a href="/">{t('Go to IM Client')}</a>
        </div>
      </Card>
    </div>
  );
}

// ==================== Overview Tab ====================

function OverviewPanel({ token, onAuthExpired, notify }) {
  const { t } = useL10n();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.getOverview(token);
      setData(res);
    } catch (err) {
      if (err.status === 401) {
        onAuthExpired();
        return;
      }
      notify(err.message || t('Failed to load system overview'), Intent.DANGER, 'error');
    } finally {
      setLoading(false);
    }
  }, [token, onAuthExpired, notify]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading && !data) {
    return (
      <div className="admin-loading-center">
        <Spinner size={36} />
      </div>
    );
  }

  if (!data) {
    return (
      <NonIdealState
        icon="dashboard"
        title={t('Unable to load system overview')}
        action={<Button icon="refresh" onClick={load} text={t('Retry')} />}
      />
    );
  }

  return (
    <div>
      <div className="admin-section-header">
        <h2 className="admin-section-title">{t('System Overview')}</h2>
        <Button icon="refresh" loading={loading} onClick={load} text={t('Refresh Data')} />
      </div>

      <div className="admin-kpi-grid">
        <Card elevation={Elevation.ONE} className="admin-kpi-card">
          <div className="admin-kpi-label">
            <span>{t('Total Enterprise Accounts')}</span>
            <Icon icon="people" intent={Intent.PRIMARY} />
          </div>
          <div className="admin-kpi-value">{data.users?.total ?? 0}</div>
          <div className="admin-kpi-sub">
            {t('Active {active} · Disabled {disabled} · Admins {admins}', { active: data.users?.active ?? 0, disabled: data.users?.disabled ?? 0, admins: data.users?.admins ?? 0 })}
          </div>
        </Card>

        <Card elevation={Elevation.ONE} className="admin-kpi-card">
          <div className="admin-kpi-label">
            <span>{t('Online Devices & Long Polling')}</span>
            <Icon icon="desktop" intent={Intent.SUCCESS} />
          </div>
          <div className="admin-kpi-value">{data.devices?.total ?? 0}</div>
          <div className="admin-kpi-sub">
            {t('Valid tokens {tokens} · Active /sync on this node {syncs}', { tokens: data.devices?.active_tokens ?? 0, syncs: data.runtime?.active_sync_longpolls ?? 0 })}
          </div>
        </Card>

        <Card elevation={Elevation.ONE} className="admin-kpi-card">
          <div className="admin-kpi-label">
            <span>{t('Rooms & Events')}</span>
            <Icon icon="chat" intent={Intent.PRIMARY} />
          </div>
          <div className="admin-kpi-value">{data.rooms?.total ?? 0}</div>
          <div className="admin-kpi-sub">
            {t('DM {direct} / Group {group} · Hot events {hot} / Archived {archived}', { direct: data.rooms?.direct ?? 0, group: data.rooms?.group ?? 0, hot: data.events?.hot_count ?? 0, archived: data.events?.archived_count ?? 0 })}
          </div>
        </Card>

        <Card elevation={Elevation.ONE} className="admin-kpi-card">
          <div className="admin-kpi-label">
            <span>{t('Media Storage & Security Audit')}</span>
            <Icon icon="shield" intent={Intent.WARNING} />
          </div>
          <div className="admin-kpi-value">{formatBytes(data.media?.total_bytes)}</div>
          <div className="admin-kpi-sub">
            {t('Media files {files} · Last 24h audit {recent} / Total {total}', { files: data.media?.file_count ?? 0, recent: data.audit?.last_24h_logs ?? 0, total: data.audit?.total_logs ?? 0 })}
          </div>
        </Card>
      </div>

      <Card elevation={Elevation.ONE}>
        <div className="admin-section-header" style={{ marginBottom: '12px' }}>
          <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>{t('Cluster & Security Policy Status')}</h3>
          <Tag intent={data.runtime?.cluster_mode === 'hazelcast' ? Intent.SUCCESS : Intent.NONE} minimal={true}>
            {t('Mode: {mode}', { mode: data.runtime?.cluster_mode || 'local' })}
          </Tag>
        </div>
        <div className="admin-runtime-grid">
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">{t('Homeserver Domain')}</div>
            <div className="admin-runtime-val admin-mono">{data.runtime?.server_name}</div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">{t('Current Node ID')}</div>
            <div className="admin-runtime-val admin-mono">{data.runtime?.node_id}</div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">{t('Cluster Leader Node')}</div>
            <div className="admin-runtime-val">
              <Tag intent={data.runtime?.cluster_leader ? Intent.SUCCESS : Intent.NONE} minimal={true}>
                {data.runtime?.cluster_leader ? 'Leader' : 'Member'}
              </Tag>
            </div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">{t('1v1 DM auto-join (dm-auto-join)')}</div>
            <div className="admin-runtime-val">
              <Tag intent={data.runtime?.dm_auto_join ? Intent.PRIMARY : Intent.NONE} minimal={true}>
                {data.runtime?.dm_auto_join ? t('Enabled (auto join)') : t('Disabled (standard invite)')}
              </Tag>
            </div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">{t('Group auto-join (group-auto-join)')}</div>
            <div className="admin-runtime-val">
              <Tag intent={data.runtime?.group_auto_join ? Intent.PRIMARY : Intent.NONE} minimal={true}>
                {data.runtime?.group_auto_join ? t('Enabled (auto accept)') : t('Disabled (standard invite)')}
              </Tag>
            </div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">{t('Open self-registration (registration-enabled)')}</div>
            <div className="admin-runtime-val">
              <Tag intent={data.runtime?.registration_enabled ? Intent.WARNING : Intent.SUCCESS} minimal={true}>
                {data.runtime?.registration_enabled ? t('Open') : t('Closed (admin-only creation)')}
              </Tag>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}

// ==================== Users Management Tab ====================

function UsersPanel({ token, adminMe, onAuthExpired, notify }) {
  const { t, lang } = useL10n();
  const minPwdLen = adminMe?.password_min_length || 6;
  const serverName = adminMe?.server_name || 'im.local';

  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(''); // '' | 'false' | 'true'
  const [roleFilter, setRoleFilter] = useState(''); // '' | 'ADMIN' | 'USER'
  const [pageSize, setPageSize] = useState(20);
  const [page, setPage] = useState(0);

  const [users, setUsers] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  // Dialogs & Drawers
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    username: '',
    displayName: '',
    department: '',
    role: 'USER',
    password: '',
    confirmPassword: ''
  });
  const [createBusy, setCreateBusy] = useState(false);

  const [editUser, setEditUser] = useState(null);
  const [editForm, setEditForm] = useState({ displayName: '', department: '', role: 'USER', disabled: false });
  const [editBusy, setEditBusy] = useState(false);

  const [resetTarget, setResetTarget] = useState(null);
  const [resetForm, setResetForm] = useState({ newPassword: '', confirmPassword: '', logoutDevices: true });
  const [resetBusy, setResetBusy] = useState(false);

  const [toggleConfirmUser, setToggleConfirmUser] = useState(null);
  const [toggleBusy, setToggleBusy] = useState(false);

  const [deviceDrawerUser, setDeviceDrawerUser] = useState(null);
  const [userDevices, setUserDevices] = useState([]);
  const [devicesLoading, setDevicesLoading] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.listUsers(token, {
        search: appliedSearch,
        disabled: statusFilter === '' ? undefined : statusFilter === 'true',
        role: roleFilter || undefined,
        limit: pageSize,
        offset: page * pageSize
      });
      setUsers(res.users || []);
      setTotal(res.total || 0);
    } catch (err) {
      if (err.status === 401) {
        onAuthExpired();
        return;
      }
      notify(err.message || t('Failed to load user list'), Intent.DANGER, 'error');
    } finally {
      setLoading(false);
    }
  }, [token, appliedSearch, statusFilter, roleFilter, pageSize, page, onAuthExpired, notify]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setPage(0);
    setAppliedSearch(search.trim());
  };

  const handleCreateUser = async (e) => {
    e.preventDefault();
    const cleanUser = createForm.username.trim().toLowerCase();
    if (!USERNAME_REGEX.test(cleanUser)) {
      notify(t('Username must be 3-64 lowercase letters, digits, or . _ = -'), Intent.WARNING, 'warning-sign');
      return;
    }
    if (createForm.password.length < minPwdLen) {
      notify(t('Password must be at least {min} characters', { min: minPwdLen }), Intent.WARNING, 'warning-sign');
      return;
    }
    if (createForm.password !== createForm.confirmPassword) {
      notify(t('The two passwords do not match'), Intent.WARNING, 'warning-sign');
      return;
    }

    setCreateBusy(true);
    try {
      const res = await adminApi.createUser(token, {
        username: cleanUser,
        password: createForm.password,
        displayName: createForm.displayName.trim() || cleanUser,
        department: createForm.department.trim(),
        role: createForm.role
      });
      notify(t('Created user {id}', { id: res.user_id }), Intent.SUCCESS, 'tick-circle');
      setCreateOpen(false);
      setCreateForm({ username: '', displayName: '', department: '', role: 'USER', password: '', confirmPassword: '' });
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || t('Failed to create user'), Intent.DANGER, 'error');
    } finally {
      setCreateBusy(false);
    }
  };

  const openEditDialog = (u) => {
    setEditUser(u);
    setEditForm({
      displayName: u.display_name || '',
      department: u.department || '',
      role: u.role || 'USER',
      disabled: Boolean(u.disabled)
    });
  };

  const handleUpdateUser = async (e) => {
    e.preventDefault();
    if (!editUser) return;
    setEditBusy(true);
    try {
      await adminApi.updateUser(token, editUser.user_id, {
        displayName: editForm.displayName.trim(),
        department: editForm.department.trim(),
        role: editForm.role,
        disabled: editForm.disabled
      });
      notify(t('Updated user {id}', { id: editUser.user_id }), Intent.SUCCESS, 'tick-circle');
      setEditUser(null);
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || t('Failed to update user'), Intent.DANGER, 'error');
    } finally {
      setEditBusy(false);
    }
  };

  const handleConfirmToggleDisabled = async () => {
    if (!toggleConfirmUser) return;
    const nextDisabled = !toggleConfirmUser.disabled;
    setToggleBusy(true);
    try {
      await adminApi.updateUser(token, toggleConfirmUser.user_id, {
        displayName: toggleConfirmUser.display_name,
        department: toggleConfirmUser.department || '',
        role: toggleConfirmUser.role,
        disabled: nextDisabled
      });
      notify(
        nextDisabled
          ? t('Disabled {id} and revoked all their devices and tokens', { id: toggleConfirmUser.user_id })
          : t('Re-enabled {id}', { id: toggleConfirmUser.user_id }),
        Intent.SUCCESS,
        'tick-circle'
      );
      setToggleConfirmUser(null);
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || t('Operation failed'), Intent.DANGER, 'error');
    } finally {
      setToggleBusy(false);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (!resetTarget) return;
    if (resetForm.newPassword.length < minPwdLen) {
      notify(t('New password must be at least {min} characters', { min: minPwdLen }), Intent.WARNING, 'warning-sign');
      return;
    }
    if (resetForm.newPassword !== resetForm.confirmPassword) {
      notify(t('The two new passwords do not match'), Intent.WARNING, 'warning-sign');
      return;
    }
    setResetBusy(true);
    try {
      await adminApi.resetPassword(token, resetTarget.user_id, {
        newPassword: resetForm.newPassword,
        logoutDevices: resetForm.logoutDevices
      });
      notify(t('Reset password for {id}', { id: resetTarget.user_id }), Intent.SUCCESS, 'tick-circle');
      setResetTarget(null);
      setResetForm({ newPassword: '', confirmPassword: '', logoutDevices: true });
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || t('Failed to reset password'), Intent.DANGER, 'error');
    } finally {
      setResetBusy(false);
    }
  };

  const handleUnlock = async (userId) => {
    try {
      await adminApi.unlockUser(token, userId);
      notify(t('Cleared brute-force login lock for {id}', { id: userId }), Intent.SUCCESS, 'unlock');
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || t('Failed to unlock'), Intent.DANGER, 'error');
    }
  };

  const openDevicesDrawer = async (u) => {
    setDeviceDrawerUser(u);
    setUserDevices([]);
    setDevicesLoading(true);
    try {
      const res = await adminApi.getUserDevices(token, u.user_id);
      setUserDevices(res.devices || []);
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || t('Failed to load device list'), Intent.DANGER, 'error');
    } finally {
      setDevicesLoading(false);
    }
  };

  const handleRevokeDevice = async (deviceId) => {
    if (!deviceDrawerUser) return;
    try {
      await adminApi.revokeUserDevice(token, deviceDrawerUser.user_id, deviceId);
      notify(t('Revoked device {id}', { id: deviceId }), Intent.SUCCESS, 'tick-circle');
      const res = await adminApi.getUserDevices(token, deviceDrawerUser.user_id);
      setUserDevices(res.devices || []);
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || t('Failed to revoke device'), Intent.DANGER, 'error');
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const isSelfEditing = editUser && editUser.user_id === adminMe?.user_id;

  return (
    <div>
      <div className="admin-section-header">
        <h2 className="admin-section-title">{t('Users & Permissions')}</h2>
        <Button intent={Intent.PRIMARY} icon="new-person" text={t('New User')} onClick={() => setCreateOpen(true)} />
      </div>

      <form className="admin-toolbar admin-toolbar-sticky" onSubmit={handleSearchSubmit}>
        <InputGroup
          className="admin-toolbar-grow"
          leftIcon="search"
          placeholder={t('Search username, display name, or department...')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          rightElement={
            search ? (
              <Button
                variant="minimal"
                icon="cross"
                onClick={() => {
                  setSearch('');
                  setAppliedSearch('');
                  setPage(0);
                }}
              />
            ) : undefined
          }
        />

        <HTMLSelect
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(0);
          }}
          options={[
            { value: '', label: t('All statuses') },
            { value: 'false', label: t('Active') },
            { value: 'true', label: t('Disabled') }
          ]}
        />

        <HTMLSelect
          value={roleFilter}
          onChange={(e) => {
            setRoleFilter(e.target.value);
            setPage(0);
          }}
          options={[
            { value: '', label: t('All roles') },
            { value: 'ADMIN', label: t('Admin (ADMIN)') },
            { value: 'USER', label: t('Employee (USER)') }
          ]}
        />

        <Button type="submit" intent={Intent.PRIMARY} icon="search" text={t('Search')} />
        <Button icon="refresh" loading={loading} onClick={loadUsers} text={t('Refresh')} />
      </form>

      <Card elevation={Elevation.ONE} className="admin-table-card">
        <div className="admin-table-scroll">
          {loading && users.length === 0 ? (
            <div className="admin-loading-center">
              <Spinner size={32} />
            </div>
          ) : users.length === 0 ? (
            <div style={{ padding: '42px 16px' }}>
              <NonIdealState icon="people" title={t('No matching users')} description={t('Adjust search criteria or click New User in the top right.')} />
            </div>
          ) : (
            <HTMLTable bordered striped interactive className="admin-table">
              <thead>
                <tr>
                  <th>Matrix User ID</th>
                  <th>{t('Display Name')}</th>
                  <th>{t('Department')}</th>
                  <th>{t('Role')}</th>
                  <th>{t('Status')}</th>
                  <th>{t('Active Devices')}</th>
                  <th>{t('Created At')}</th>
                  <th style={{ width: '320px' }}>{t('Actions')}</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const isSelf = u.user_id === adminMe?.user_id;
                  return (
                    <tr key={u.user_id}>
                      <td className="admin-mono">
                        {u.user_id}
                        {isSelf && (
                          <Tag intent={Intent.PRIMARY} minimal={true} style={{ marginLeft: '6px' }}>
                            {t('Current')}
                          </Tag>
                        )}
                      </td>
                      <td>{u.display_name || '-'}</td>
                      <td>{u.department || <span className="admin-muted">{t('Unassigned')}</span>}</td>
                      <td>
                        <Tag intent={u.role === 'ADMIN' ? Intent.PRIMARY : Intent.NONE} minimal={true}>
                          {u.role}
                        </Tag>
                      </td>
                      <td>
                        <div className="admin-status-tags">
                          <Tag intent={u.disabled ? Intent.DANGER : Intent.SUCCESS} minimal={true}>
                            {u.disabled ? t('Disabled') : t('Active')}
                          </Tag>
                          {u.locked && (
                            <Tag intent={Intent.WARNING} icon="lock" title={t('Remaining {time}', { time: formatRemainingMs(u.lockout_remaining_ms, t) })}>
                              {t('Locked')}
                            </Tag>
                          )}
                        </div>
                      </td>
                      <td>
                        <Button
                          variant="minimal"
                          size="small"
                          icon="desktop"
                          text={t('{count} devices', { count: u.device_count ?? 0 })}
                          onClick={() => openDevicesDrawer(u)}
                        />
                      </td>
                      <td className="admin-muted">{formatDateTime(u.created_at, lang)}</td>
                      <td>
                        <ButtonGroup variant="minimal">
                          <Button size="small" icon="edit" text={t('Edit')} onClick={() => openEditDialog(u)} />
                          <Button
                            size="small"
                            icon="key"
                            text={t('Reset Password')}
                            onClick={() => {
                              setResetTarget(u);
                              setResetForm({ newPassword: '', confirmPassword: '', logoutDevices: true });
                            }}
                          />
                          <Button
                            size="small"
                            icon="unlock"
                            intent={u.locked ? Intent.WARNING : Intent.NONE}
                            text={t('Unlock')}
                            onClick={() => handleUnlock(u.user_id)}
                          />
                          <Button
                            size="small"
                            disabled={isSelf}
                            icon={u.disabled ? 'tick-circle' : 'ban-circle'}
                            intent={u.disabled ? Intent.SUCCESS : Intent.DANGER}
                            text={u.disabled ? t('Enable') : t('Disable')}
                            title={isSelf ? t('Cannot disable the current admin account') : undefined}
                            onClick={() => setToggleConfirmUser(u)}
                          />
                        </ButtonGroup>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </HTMLTable>
          )}
        </div>

        <div className="admin-pagination">
          <span>
            {t('Total')} <strong>{total}</strong> {t('users · Page {page} / {totalPages}', { page: page + 1, totalPages })}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <HTMLSelect
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(0);
              }}
              options={[
                { value: 10, label: t('{count} / page', { count: 10 }) },
                { value: 20, label: t('{count} / page', { count: 20 }) },
                { value: 50, label: t('{count} / page', { count: 50 }) }
              ]}
            />
            <ButtonGroup>
              <Button size="small" icon="chevron-left" disabled={page <= 0} onClick={() => setPage((p) => p - 1)} />
              <Button size="small" icon="chevron-right" disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)} />
            </ButtonGroup>
          </div>
        </div>
      </Card>

      {/* Create User Dialog */}
      <Dialog
        isOpen={createOpen}
        onClose={() => !createBusy && setCreateOpen(false)}
        title={t('Create Enterprise User')}
        icon="new-person"
        canOutsideClickClose={false}
      >
        <form onSubmit={handleCreateUser}>
          <DialogBody>
            <FormGroup
              label={t('Username')}
              labelInfo={t('(required)')}
              helperText={
                createForm.username.trim()
                  ? t('Will create @{user}:{server}', { user: createForm.username.trim().toLowerCase(), server: serverName })
                  : t('3-64 lowercase letters, digits, or . _ = -')
              }
            >
              <InputGroup
                leftIcon="user"
                placeholder={t('e.g. zhangsan')}
                value={createForm.username}
                onChange={(e) => setCreateForm((f) => ({ ...f, username: e.target.value }))}
              />
            </FormGroup>

            <FormGroup label={t('Display Name')}>
              <InputGroup
                leftIcon="id-number"
                placeholder={t('e.g. Zhang San')}
                value={createForm.displayName}
                onChange={(e) => setCreateForm((f) => ({ ...f, displayName: e.target.value }))}
              />
            </FormGroup>

            <FormGroup label={t('Department')}>
              <InputGroup
                leftIcon="office"
                placeholder={t('e.g. R&D')}
                value={createForm.department}
                onChange={(e) => setCreateForm((f) => ({ ...f, department: e.target.value }))}
              />
            </FormGroup>

            <FormGroup label={t('Role')}>
              <HTMLSelect
                fill
                value={createForm.role}
                onChange={(e) => setCreateForm((f) => ({ ...f, role: e.target.value }))}
                options={[
                  { value: 'USER', label: t('Regular User (USER)') },
                  { value: 'ADMIN', label: t('Admin (ADMIN)') }
                ]}
              />
            </FormGroup>

            <FormGroup label={t('Initial Password')} labelInfo={t('(at least {min} characters)', { min: minPwdLen })}>
              <InputGroup
                leftIcon="lock"
                type="password"
                value={createForm.password}
                onChange={(e) => setCreateForm((f) => ({ ...f, password: e.target.value }))}
              />
            </FormGroup>

            <FormGroup label={t('Confirm Password')} labelInfo={t('(required)')}>
              <InputGroup
                leftIcon="lock"
                type="password"
                value={createForm.confirmPassword}
                onChange={(e) => setCreateForm((f) => ({ ...f, confirmPassword: e.target.value }))}
              />
            </FormGroup>
          </DialogBody>
          <DialogFooter
            actions={
              <>
                <Button text={t('Cancel')} disabled={createBusy} onClick={() => setCreateOpen(false)} />
                <Button type="submit" intent={Intent.PRIMARY} loading={createBusy} text={t('Create User')} />
              </>
            }
          />
        </form>
      </Dialog>

      {/* Edit User Dialog */}
      <Dialog
        isOpen={Boolean(editUser)}
        onClose={() => !editBusy && setEditUser(null)}
        title={t('Edit User {id}', { id: editUser?.user_id || '' })}
        icon="edit"
        canOutsideClickClose={false}
      >
        <form onSubmit={handleUpdateUser}>
          <DialogBody>
            {isSelfEditing && (
              <Callout intent={Intent.WARNING} icon="info-sign" style={{ marginBottom: '12px', fontSize: '12px' }}>
                {t('You are editing your own admin account; admins cannot downgrade or disable themselves.')}
              </Callout>
            )}
            <FormGroup label={t('Display Name')}>
              <InputGroup
                value={editForm.displayName}
                onChange={(e) => setEditForm((f) => ({ ...f, displayName: e.target.value }))}
              />
            </FormGroup>
            <FormGroup label={t('Department')}>
              <InputGroup
                value={editForm.department}
                onChange={(e) => setEditForm((f) => ({ ...f, department: e.target.value }))}
              />
            </FormGroup>
            <FormGroup label={t('Role')}>
              <HTMLSelect
                fill
                disabled={isSelfEditing}
                value={editForm.role}
                onChange={(e) => setEditForm((f) => ({ ...f, role: e.target.value }))}
                options={[
                  { value: 'USER', label: t('Regular User (USER)') },
                  { value: 'ADMIN', label: t('Admin (ADMIN)') }
                ]}
              />
            </FormGroup>
            <Switch
              disabled={isSelfEditing}
              checked={editForm.disabled}
              label={t('Disable this account (immediately revokes all devices and Access Tokens)')}
              onChange={(e) => setEditForm((f) => ({ ...f, disabled: e.target.checked }))}
            />
          </DialogBody>
          <DialogFooter
            actions={
              <>
                <Button text={t('Cancel')} disabled={editBusy} onClick={() => setEditUser(null)} />
                <Button type="submit" intent={Intent.PRIMARY} loading={editBusy} text={t('Save Changes')} />
              </>
            }
          />
        </form>
      </Dialog>

      {/* Reset Password Dialog */}
      <Dialog
        isOpen={Boolean(resetTarget)}
        onClose={() => !resetBusy && setResetTarget(null)}
        title={t('Reset Password · {id}', { id: resetTarget?.user_id || '' })}
        icon="key"
        canOutsideClickClose={false}
      >
        <form onSubmit={handleResetPassword}>
          <DialogBody>
            <FormGroup label={t('New Password')} labelInfo={t('(at least {min} characters)', { min: minPwdLen })}>
              <InputGroup
                leftIcon="lock"
                type="password"
                value={resetForm.newPassword}
                onChange={(e) => setResetForm((f) => ({ ...f, newPassword: e.target.value }))}
                autoFocus
              />
            </FormGroup>
            <FormGroup label={t('Confirm New Password')}>
              <InputGroup
                leftIcon="lock"
                type="password"
                value={resetForm.confirmPassword}
                onChange={(e) => setResetForm((f) => ({ ...f, confirmPassword: e.target.value }))}
              />
            </FormGroup>
            <Switch
              checked={resetForm.logoutDevices}
              label={t('Sign out all logged-in devices after reset (also clears failed-login lock)')}
              onChange={(e) => setResetForm((f) => ({ ...f, logoutDevices: e.target.checked }))}
            />
          </DialogBody>
          <DialogFooter
            actions={
              <>
                <Button text={t('Cancel')} disabled={resetBusy} onClick={() => setResetTarget(null)} />
                <Button type="submit" intent={Intent.WARNING} loading={resetBusy} text={t('Confirm Reset')} />
              </>
            }
          />
        </form>
      </Dialog>

      {/* Enable / Disable Confirm Alert */}
      <Alert
        isOpen={Boolean(toggleConfirmUser)}
        cancelButtonText={t('Cancel')}
        confirmButtonText={toggleConfirmUser?.disabled ? t('Confirm Enable') : t('Confirm Disable')}
        intent={toggleConfirmUser?.disabled ? Intent.SUCCESS : Intent.DANGER}
        icon={toggleConfirmUser?.disabled ? 'tick-circle' : 'ban-circle'}
        loading={toggleBusy}
        onCancel={() => setToggleConfirmUser(null)}
        onConfirm={handleConfirmToggleDisabled}
      >
        {toggleConfirmUser?.disabled ? (
          <p>
            {t('Are you sure you want to re-enable account')} <strong>{toggleConfirmUser.user_id}</strong> {t('? This user will be able to log in with their password again.')}
          </p>
        ) : (
          <p>
            {t('Are you sure you want to disable account')} <strong>{toggleConfirmUser?.user_id}</strong> {t('? Disabling will')} <strong>{t('immediately revoke all their devices, Access Tokens and E2EE one-time keys')}</strong> {t('and block new logins.')}
          </p>
        )}
      </Alert>

      {/* User Devices Drawer */}
      <Drawer
        isOpen={Boolean(deviceDrawerUser)}
        onClose={() => setDeviceDrawerUser(null)}
        position={Position.RIGHT}
        size={DrawerSize.SMALL}
        icon="desktop"
        title={t('Device Management · {id}', { id: deviceDrawerUser?.user_id || '' })}
      >
        <div className="admin-drawer-body">
          {devicesLoading ? (
            <div className="admin-loading-center">
              <Spinner size={28} />
            </div>
          ) : userDevices.length === 0 ? (
            <NonIdealState icon="desktop" title={t('No active devices')} description={t('This user is not logged in on any device.')} />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {userDevices.map((d) => {
                const isCurrentAdminDev =
                  deviceDrawerUser?.user_id === adminMe?.user_id && d.device_id === adminMe?.device_id;
                return (
                  <Card key={d.device_id} elevation={Elevation.ONE} style={{ padding: '12px 14px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <div>
                        <div className="admin-mono" style={{ fontWeight: 600 }}>
                          {d.device_id}
                        </div>
                        <div className="admin-muted" style={{ marginTop: '2px' }}>
                          {d.display_name || t('Unnamed Device')}
                        </div>
                      </div>
                      <Button
                        size="small"
                        variant="minimal"
                        intent={Intent.DANGER}
                        icon="trash"
                        text={t('Revoke')}
                        disabled={isCurrentAdminDev}
                        title={isCurrentAdminDev ? t('Cannot revoke the current admin session device') : t('Immediately revoke this device and its keys')}
                        onClick={() => handleRevokeDevice(d.device_id)}
                      />
                    </div>
                    <Divider style={{ margin: '8px 0' }} />
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }}>
                      <Tag minimal={true} intent={d.has_e2ee_keys ? Intent.SUCCESS : Intent.WARNING}>
                        {d.has_e2ee_keys ? t('E2EE public key reported') : t('No E2EE public key')}
                      </Tag>
                      <Tag minimal={true} intent={Intent.NONE}>
                        {t('Valid tokens: {count}', { count: d.active_tokens ?? 0 })}
                      </Tag>
                      {isCurrentAdminDev && (
                        <Tag minimal={true} intent={Intent.PRIMARY}>
                          {t('Current admin session')}
                        </Tag>
                      )}
                    </div>
                    <div className="admin-muted">{t('Last seen: {time}', { time: formatDateTime(d.last_seen_ts, lang) })}</div>
                    <div className="admin-muted">{t('Created: {time}', { time: formatDateTime(d.created_at, lang) })}</div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      </Drawer>
    </div>
  );
}

// ==================== Audit Logs Tab ====================

function AuditLogsPanel({ token, onAuthExpired, notify }) {
  const { t, lang } = useL10n();
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [outcome, setOutcome] = useState('');
  const [target, setTarget] = useState('');
  const [sinceInput, setSinceInput] = useState('');
  const [untilInput, setUntilInput] = useState('');

  const [query, setQuery] = useState({});
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [selectedLog, setSelectedLog] = useState(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.listAuditLogs(token, {
        ...query,
        limit: pageSize,
        offset: page * pageSize
      });
      setItems(res.items || []);
      setTotal(res.total || 0);
    } catch (err) {
      if (err.status === 401) {
        onAuthExpired();
        return;
      }
      notify(err.message || t('Failed to load audit logs'), Intent.DANGER, 'error');
    } finally {
      setLoading(false);
    }
  }, [token, query, pageSize, page, onAuthExpired, notify]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const handleFilterSubmit = (e) => {
    e.preventDefault();
    setPage(0);
    setQuery({
      actor: actor.trim() || undefined,
      action: action || undefined,
      outcome: outcome || undefined,
      target: target.trim() || undefined,
      sinceTs: sinceInput ? new Date(sinceInput).getTime() : undefined,
      untilTs: untilInput ? new Date(untilInput).getTime() : undefined
    });
  };

  const handleResetFilters = () => {
    setActor('');
    setAction('');
    setOutcome('');
    setTarget('');
    setSinceInput('');
    setUntilInput('');
    setPage(0);
    setQuery({});
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div>
      <div className="admin-section-header">
        <h2 className="admin-section-title">{t('Security & Operation Audit Logs')}</h2>
        <Button icon="refresh" loading={loading} onClick={loadLogs} text={t('Refresh')} />
      </div>

      <form className="admin-toolbar admin-toolbar-sticky" onSubmit={handleFilterSubmit}>
        <InputGroup
          leftIcon="user"
          placeholder={t('Actor (e.g. admin)')}
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          style={{ width: '170px' }}
        />

        <HTMLSelect
          value={action}
          onChange={(e) => setAction(e.target.value)}
          options={getAuditActionOptions(t)}
        />

        <HTMLSelect
          value={outcome}
          onChange={(e) => setOutcome(e.target.value)}
          options={[
            { value: '', label: t('All outcomes') },
            { value: 'SUCCESS', label: 'SUCCESS' },
            { value: 'FAILED', label: 'FAILED' },
            { value: 'DENIED', label: 'DENIED' }
          ]}
        />

        <InputGroup
          leftIcon="locate"
          placeholder={t('Target ID (user/room/IP)')}
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          style={{ width: '180px' }}
        />

        <input
          type="datetime-local"
          className="admin-date-input"
          title={t('Start time')}
          value={sinceInput}
          onChange={(e) => setSinceInput(e.target.value)}
        />
        <span className="admin-muted">{t('to')}</span>
        <input
          type="datetime-local"
          className="admin-date-input"
          title={t('End time')}
          value={untilInput}
          onChange={(e) => setUntilInput(e.target.value)}
        />

        <Button type="submit" intent={Intent.PRIMARY} icon="filter" text={t('Filter')} />
        <Button icon="reset" text={t('Reset')} onClick={handleResetFilters} />
      </form>

      <Card elevation={Elevation.ONE} className="admin-table-card">
        <div className="admin-table-scroll">
          {loading && items.length === 0 ? (
            <div className="admin-loading-center">
              <Spinner size={32} />
            </div>
          ) : items.length === 0 ? (
            <div style={{ padding: '42px 16px' }}>
              <NonIdealState icon="history" title={t('No matching audit records')} />
            </div>
          ) : (
            <HTMLTable bordered striped interactive className="admin-table">
              <thead>
                <tr>
                  <th>{t('Time')}</th>
                  <th>{t('Actor')}</th>
                  <th>{t('Client IP')}</th>
                  <th>{t('Action')}</th>
                  <th>{t('Target')}</th>
                  <th>{t('Outcome')}</th>
                  <th>{t('Details')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} onClick={() => setSelectedLog(item)} style={{ cursor: 'pointer' }}>
                    <td className="admin-muted" style={{ whiteSpace: 'nowrap' }}>
                      {formatDateTime(item.created_at, lang)}
                    </td>
                    <td>
                      <div className="admin-mono">{item.actor_user_id || t('(anonymous)')}</div>
                      {item.actor_device_id && <div className="admin-muted admin-mono">{item.actor_device_id}</div>}
                    </td>
                    <td className="admin-mono">{item.client_ip || '-'}</td>
                    <td>
                      <Tag minimal={true} className="admin-mono">
                        {item.action}
                      </Tag>
                    </td>
                    <td>
                      {item.target_type && (
                        <Tag minimal={true} intent={Intent.NONE} style={{ marginRight: '6px' }}>
                          {item.target_type}
                        </Tag>
                      )}
                      <span className="admin-mono">{item.target_id || '-'}</span>
                    </td>
                    <td>
                      <Tag intent={outcomeIntent(item.outcome)} minimal={true}>
                        {item.outcome}
                      </Tag>
                    </td>
                    <td>
                      <Button
                        size="small"
                        variant="minimal"
                        icon="eye-open"
                        text={t('View')}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedLog(item);
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </HTMLTable>
          )}
        </div>

        <div className="admin-pagination">
          <span>
            {t('Total')} <strong>{total}</strong> {t('audit records · Page {page} / {totalPages}', { page: page + 1, totalPages })}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <HTMLSelect
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(0);
              }}
              options={[
                { value: 25, label: t('{count} / page', { count: 25 }) },
                { value: 50, label: t('{count} / page', { count: 50 }) },
                { value: 100, label: t('{count} / page', { count: 100 }) }
              ]}
            />
            <ButtonGroup>
              <Button size="small" icon="chevron-left" disabled={page <= 0} onClick={() => setPage((p) => p - 1)} />
              <Button size="small" icon="chevron-right" disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)} />
            </ButtonGroup>
          </div>
        </div>
      </Card>

      {/* Audit Detail Drawer */}
      <Drawer
        isOpen={Boolean(selectedLog)}
        onClose={() => setSelectedLog(null)}
        position={Position.RIGHT}
        size={DrawerSize.SMALL}
        icon="history"
        title={t('Audit Record Details')}
      >
        {selectedLog && (
          <div className="admin-drawer-body">
            <div className="admin-detail-list">
              <div className="admin-detail-label">{t('Audit ID')}</div>
              <div className="admin-detail-val admin-mono">{selectedLog.id}</div>

              <div className="admin-detail-label">{t('Timestamp')}</div>
              <div className="admin-detail-val">{formatDateTime(selectedLog.created_at, lang)}</div>

              <div className="admin-detail-label">{t('Action')}</div>
              <div className="admin-detail-val">
                <Tag minimal={true} className="admin-mono">{selectedLog.action}</Tag>
              </div>

              <div className="admin-detail-label">{t('Outcome')}</div>
              <div className="admin-detail-val">
                <Tag intent={outcomeIntent(selectedLog.outcome)}>{selectedLog.outcome}</Tag>
              </div>

              <div className="admin-detail-label">{t('Actor')}</div>
              <div className="admin-detail-val admin-mono">{selectedLog.actor_user_id || t('(anonymous)')}</div>

              <div className="admin-detail-label">{t('Device')}</div>
              <div className="admin-detail-val admin-mono">{selectedLog.actor_device_id || '-'}</div>

              <div className="admin-detail-label">{t('Client IP')}</div>
              <div className="admin-detail-val admin-mono">{selectedLog.client_ip || '-'}</div>

              <div className="admin-detail-label">{t('Target Type')}</div>
              <div className="admin-detail-val">{selectedLog.target_type || '-'}</div>

              <div className="admin-detail-label">{t('Target ID')}</div>
              <div className="admin-detail-val admin-mono">{selectedLog.target_id || '-'}</div>
            </div>

            <Divider />

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '12px' }}>
              <strong style={{ fontSize: '13px' }}>{t('Extended Details (detail_json)')}</strong>
              <Button
                size="small"
                variant="minimal"
                icon="duplicate"
                text={t('Copy JSON')}
                onClick={() => {
                  navigator.clipboard?.writeText(JSON.stringify(selectedLog, null, 2));
                  notify(t('Copied audit record JSON'), Intent.PRIMARY, 'clipboard');
                }}
              />
            </div>
            <pre className="admin-json-pre">
              {selectedLog.details ? JSON.stringify(selectedLog.details, null, 2) : '{}'}
            </pre>
          </div>
        )}
      </Drawer>
    </div>
  );
}

// ==================== Rooms Metadata Tab ====================

function RoomsPanel({ token, onAuthExpired, notify }) {
  const { t, lang } = useL10n();
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [pageSize, setPageSize] = useState(20);
  const [page, setPage] = useState(0);

  const [rooms, setRooms] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const loadRooms = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.listRooms(token, {
        search: appliedSearch,
        isDirect: typeFilter === '' ? undefined : typeFilter === 'true',
        limit: pageSize,
        offset: page * pageSize
      });
      setRooms(res.rooms || []);
      setTotal(res.total || 0);
    } catch (err) {
      if (err.status === 401) {
        onAuthExpired();
        return;
      }
      notify(err.message || t('Failed to load room list'), Intent.DANGER, 'error');
    } finally {
      setLoading(false);
    }
  }, [token, appliedSearch, typeFilter, pageSize, page, onAuthExpired, notify]);

  useEffect(() => {
    loadRooms();
  }, [loadRooms]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div>
      <div className="admin-section-header">
        <h2 className="admin-section-title">{t('Room Metadata View')}</h2>
        <Button icon="refresh" loading={loading} onClick={loadRooms} text={t('Refresh')} />
      </div>

      <Callout intent={Intent.NONE} icon="lock" style={{ marginBottom: '14px', fontSize: '12px' }}>
        {t('End-to-end encryption (E2EE) is active: the admin console only displays room statistical metadata and does not parse or expose any encrypted chat content.')}
      </Callout>

      <form
        className="admin-toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(0);
          setAppliedSearch(search.trim());
        }}
      >
        <InputGroup
          className="admin-toolbar-grow"
          leftIcon="search"
          placeholder={t('Search Room ID or creator...')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <HTMLSelect
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value);
            setPage(0);
          }}
          options={[
            { value: '', label: t('All types') },
            { value: 'true', label: t('1v1 DM') },
            { value: 'false', label: t('Group room') }
          ]}
        />
        <Button type="submit" intent={Intent.PRIMARY} icon="search" text={t('Search')} />
      </form>

      <Card elevation={Elevation.ONE} className="admin-table-card">
        <div className="admin-table-scroll">
          {loading && rooms.length === 0 ? (
            <div className="admin-loading-center">
              <Spinner size={32} />
            </div>
          ) : rooms.length === 0 ? (
            <div style={{ padding: '42px 16px' }}>
              <NonIdealState icon="chat" title={t('No room data')} />
            </div>
          ) : (
            <HTMLTable bordered striped className="admin-table">
              <thead>
                <tr>
                  <th>Room ID</th>
                  <th>{t('Type')}</th>
                  <th>{t('Creator')}</th>
                  <th>{t('Joined Members')}</th>
                  <th>{t('Pending Invites')}</th>
                  <th>{t('Hot Events')}</th>
                  <th>{t('Created At')}</th>
                </tr>
              </thead>
              <tbody>
                {rooms.map((r) => (
                  <tr key={r.room_id}>
                    <td className="admin-mono">{r.room_id}</td>
                    <td>
                      <Tag minimal={true} intent={r.is_direct ? Intent.PRIMARY : Intent.SUCCESS}>
                        {r.is_direct ? t('DM') : t('Group')}
                      </Tag>
                    </td>
                    <td className="admin-mono">{r.creator}</td>
                    <td>{r.joined_count}</td>
                    <td>{r.invited_count}</td>
                    <td>{r.event_count}</td>
                    <td className="admin-muted">{formatDateTime(r.created_at, lang)}</td>
                  </tr>
                ))}
              </tbody>
            </HTMLTable>
          )}
        </div>

        <div className="admin-pagination">
          <span>
            {t('Total')} <strong>{total}</strong> {t('rooms · Page {page} / {totalPages}', { page: page + 1, totalPages })}
          </span>
          <ButtonGroup>
            <Button size="small" icon="chevron-left" disabled={page <= 0} onClick={() => setPage((p) => p - 1)} />
            <Button size="small" icon="chevron-right" disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)} />
          </ButtonGroup>
        </div>
      </Card>
    </div>
  );
}

// ==================== Root Admin Application ====================

export default function AdminApp() {
  const { t } = useL10n();
  const [stage, setStage] = useState('checking'); // 'checking' | 'setup' | 'login' | 'console'
  const [bootstrapInfo, setBootstrapInfo] = useState(null);
  const [bootError, setBootError] = useState('');
  const [loginPrefillUser, setLoginPrefillUser] = useState('');
  const [loginBanner, setLoginBanner] = useState('');

  const [session, setSession] = useState(null);
  const [adminMe, setAdminMe] = useState(null);
  const [activeTab, setActiveTab] = useState('users');
  const toasterRef = useRef(null);

  const notify = useCallback((message, intent = Intent.PRIMARY, icon = 'info-sign') => {
    toasterRef.current?.show({
      message,
      intent,
      icon,
      timeout: 4500
    });
  }, []);

  const initFlow = useCallback(async () => {
    setStage('checking');
    setBootError('');
    try {
      const status = await adminApi.getBootstrapStatus();
      setBootstrapInfo(status);

      if (!status.initialized) {
        clearAdminSession();
        replaceAdminUrl('/admin/setup');
        setStage('setup');
        return;
      }

      if (window.location.pathname === '/admin/setup') {
        replaceAdminUrl('/admin');
      }

      const saved = loadAdminSession();
      if (saved?.accessToken) {
        try {
          const profile = await adminApi.getAdminMe(saved.accessToken);
          setSession(saved);
          setAdminMe(profile);
          setStage('console');
          return;
        } catch (_) {
          clearAdminSession();
        }
      }

      setStage('login');
    } catch (err) {
      setBootError(err.message || t('Cannot connect to backend service'));
    }
  }, []);

  useEffect(() => {
    initFlow();
  }, [initFlow]);

  const handleAuthExpired = useCallback(() => {
    clearAdminSession();
    setSession(null);
    setAdminMe(null);
    replaceAdminUrl('/admin');
    setLoginBanner('');
    setStage('login');
    notify(t('Admin login session expired; please log in again'), Intent.WARNING, 'warning-sign');
  }, [notify]);

  const handleLogout = async () => {
    const curToken = session?.accessToken;
    clearAdminSession();
    setSession(null);
    setAdminMe(null);
    setLoginBanner('');
    replaceAdminUrl('/admin');
    setStage('login');
    if (curToken) {
      adminApi.logout(curToken).catch(() => { });
    }
    notify(t('Signed out of the admin console'), Intent.PRIMARY, 'log-out');
  };

  let content;
  if (stage === 'checking') {
    content = (
      <div className="admin-auth-shell">
        <Card elevation={Elevation.THREE} className="admin-auth-card" style={{ textAlign: 'center' }}>
          {bootError ? (
            <NonIdealState
              icon="offline"
              title={t('Failed to connect to server')}
              description={bootError}
              action={<Button intent={Intent.PRIMARY} icon="refresh" text={t('Retry')} onClick={initFlow} />}
            />
          ) : (
            <div style={{ padding: '24px 0' }}>
              <Spinner size={36} />
              <p style={{ marginTop: '14px', color: '#5f6b7c', fontSize: '13px' }}>
                {t('Checking admin initialization status...')}
              </p>
            </div>
          )}
        </Card>
      </div>
    );
  } else if (stage === 'setup') {
    content = (
      <SetupPage
        bootstrapInfo={bootstrapInfo}
        onSetupComplete={(createdUsername) => {
          setBootstrapInfo((prev) => ({ ...(prev || {}), initialized: true }));
          setLoginPrefillUser(createdUsername);
          setLoginBanner(t('Admin account "{name}" created successfully. Use it to log in to the admin console.', { name: createdUsername }));
          replaceAdminUrl('/admin');
          setStage('login');
        }}
      />
    );
  } else if (stage === 'login') {
    content = (
      <LoginPage
        bootstrapInfo={bootstrapInfo}
        initialUsername={loginPrefillUser}
        bannerMessage={loginBanner}
        onLoginSuccess={(sess, profile) => {
          setSession(sess);
          setAdminMe(profile);
          setLoginBanner('');
          replaceAdminUrl('/admin');
          setStage('console');
          notify(t('Welcome back, {name}', { name: profile.display_name || profile.user_id }), Intent.SUCCESS, 'tick-circle');
        }}
      />
    );
  } else {
    content = (
      <div className="admin-console">

        <Navbar fixedToTop style={{ zIndex: 4 }}>
          <NavbarGroup align={Alignment.START}>
            <NavbarHeading className="admin-navbar-brand">
              <img src="/assets/logo.png" alt="Logo" className="admin-navbar-logo" />
              <span>{t('Enterprise IM Admin Console')}</span>
            </NavbarHeading>
            <NavbarDivider />
            <Tabs
              id="admin-nav-tabs"
              selectedTabId={activeTab}
              onChange={(tabId) => setActiveTab(String(tabId))}
            >
              <Tab id="overview" title={t('System Overview')} icon="dashboard" />
              <Tab id="users" title={t('Users')} icon="people" />
              <Tab id="audit" title={t('Audit Logs')} icon="history" />
              <Tab id="rooms" title={t('Rooms')} icon="chat" />
            </Tabs>
          </NavbarGroup>

          <NavbarGroup align={Alignment.END} className="admin-navbar-user">
            <Tag intent={Intent.PRIMARY} minimal icon="user">
              {adminMe?.display_name || adminMe?.username} ({adminMe?.user_id})
            </Tag>
            <Button variant="minimal" size="small" icon="chat" text={t('IM Client')} onClick={() => window.open('/', '_blank', 'noopener,noreferrer')} />
            <Button variant="minimal" size="small" intent={Intent.DANGER} icon="log-out" text={t('Log out')} onClick={handleLogout} />
          </NavbarGroup>
        </Navbar>

        <main className="admin-main">
          {activeTab === 'overview' && (
            <OverviewPanel token={session.accessToken} onAuthExpired={handleAuthExpired} notify={notify} />
          )}
          {activeTab === 'users' && (
            <UsersPanel token={session.accessToken} adminMe={adminMe} onAuthExpired={handleAuthExpired} notify={notify} />
          )}
          {activeTab === 'audit' && (
            <AuditLogsPanel token={session.accessToken} onAuthExpired={handleAuthExpired} notify={notify} />
          )}
          {activeTab === 'rooms' && (
            <RoomsPanel token={session.accessToken} onAuthExpired={handleAuthExpired} notify={notify} />
          )}
        </main>
      </div>
    );
  }

  return (
    <>
      <OverlayToaster ref={toasterRef} position={Position.TOP} maxToasts={4} />
      {content}
    </>
  );
}
