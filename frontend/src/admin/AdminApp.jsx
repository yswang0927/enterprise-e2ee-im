import React, { useState, useEffect, useCallback } from 'react';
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

const USERNAME_REGEX = /^[a-z0-9._=-]{3,64}$/;

const AUDIT_ACTION_OPTIONS = [
  { value: '', label: '全部动作' },
  { value: 'ADMIN_BOOTSTRAP', label: '初始化管理员 (ADMIN_BOOTSTRAP)' },
  { value: 'LOGIN_SUCCESS', label: '登录成功 (LOGIN_SUCCESS)' },
  { value: 'LOGIN_FAILED', label: '登录失败 (LOGIN_FAILED)' },
  { value: 'LOGIN_LOCKED', label: '防爆破锁定 (LOGIN_LOCKED)' },
  { value: 'LOGIN_RATE_LIMITED', label: 'IP 限流拦截 (LOGIN_RATE_LIMITED)' },
  { value: 'LOGOUT', label: '退出登录 (LOGOUT)' },
  { value: 'LOGOUT_ALL', label: '全端登出 (LOGOUT_ALL)' },
  { value: 'REGISTER', label: '自助注册 (REGISTER)' },
  { value: 'PASSWORD_CHANGE', label: '用户改密 (PASSWORD_CHANGE)' },
  { value: 'ACCOUNT_DEACTIVATE', label: '用户注销 (ACCOUNT_DEACTIVATE)' },
  { value: 'DEVICE_DELETE', label: '删除设备 (DEVICE_DELETE)' },
  { value: 'CROSS_SIGNING_UPLOAD', label: '跨签上传 (CROSS_SIGNING_UPLOAD)' },
  { value: 'ROOM_KICK', label: '移出成员 (ROOM_KICK)' },
  { value: 'ROOM_STATE_UPDATE', label: '敏感状态修改 (ROOM_STATE_UPDATE)' },
  { value: 'EVENT_REDACT', label: '消息撤回 (EVENT_REDACT)' },
  { value: 'ADMIN_ACCESS_DENIED', label: '越权访问拒绝 (ADMIN_ACCESS_DENIED)' },
  { value: 'ADMIN_USER_CREATE', label: '管理员建号 (ADMIN_USER_CREATE)' },
  { value: 'ADMIN_USER_UPDATE', label: '管理员修改用户 (ADMIN_USER_UPDATE)' },
  { value: 'ADMIN_PASSWORD_RESET', label: '管理员重置密码 (ADMIN_PASSWORD_RESET)' },
  { value: 'ADMIN_USER_UNLOCK', label: '管理员解除锁定 (ADMIN_USER_UNLOCK)' },
  { value: 'ADMIN_DEVICE_REVOKE', label: '管理员吊销设备 (ADMIN_DEVICE_REVOKE)' }
];

function formatDateTime(ts) {
  if (!ts) return '-';
  try {
    return new Date(Number(ts)).toLocaleString('zh-CN', { hour12: false });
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

function formatRemainingMs(ms) {
  const sec = Math.ceil(Number(ms || 0) / 1000);
  if (sec < 60) return `${sec} 秒`;
  return `${Math.ceil(sec / 60)} 分钟`;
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
  } catch (_) {}
}

// ==================== Floating Blueprint Callout Toasts ====================

function ToastStack({ toasts, onDismiss }) {
  if (!toasts.length) return null;
  return (
    <div className="admin-toast-stack">
      {toasts.map((t) => (
        <Callout
          key={t.id}
          intent={t.intent || Intent.PRIMARY}
          icon={t.icon}
          className="admin-toast-item"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
            <div style={{ fontSize: '13px', lineHeight: 1.45 }}>{t.message}</div>
            <Button variant="minimal" size="small" icon="cross" onClick={() => onDismiss(t.id)} />
          </div>
        </Callout>
      ))}
    </div>
  );
}

// ==================== Initial Admin Setup Page (/admin/setup) ====================

function SetupPage({ bootstrapInfo, onSetupComplete }) {
  const serverName = bootstrapInfo?.server_name || 'im.local';
  const minPwdLen = bootstrapInfo?.password_min_length || 6;

  const [username, setUsername] = useState('admin');
  const [displayName, setDisplayName] = useState('系统管理员');
  const [department, setDepartment] = useState('安全与运维部');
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
      setError('管理员账号须为 3-64 位小写字母、数字或 . _ = -');
      return;
    }
    if (!passwordValid) {
      setError(`密码长度不能少于 ${minPwdLen} 位`);
      return;
    }
    if (!confirmMatches) {
      setError('两次输入的密码不一致');
      return;
    }

    setSubmitting(true);
    try {
      const res = await adminApi.bootstrapAdmin({
        username: cleanUser,
        password,
        confirmPassword,
        displayName: displayName.trim() || '系统管理员',
        department: department.trim()
      });
      onSetupComplete(res.username || cleanUser);
    } catch (err) {
      setError(err.message || '初始化管理员账号失败');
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
            <h1 className="admin-auth-title">初始化系统管理员</h1>
            <p className="admin-auth-subtitle">首次部署引导 · Homeserver: {serverName}</p>
          </div>
        </div>

        <Callout intent={Intent.PRIMARY} icon="info-sign" style={{ marginBottom: '16px', fontSize: '12px' }}>
          当前系统尚未配置任何管理员账号。请创建首个企业超级管理员账号，创建完成后将跳转回 <code>/admin</code> 登录页。
        </Callout>

        {error && (
          <Callout intent={Intent.DANGER} icon="error" style={{ marginBottom: '14px', fontSize: '13px' }}>
            {error}
          </Callout>
        )}

        <form onSubmit={handleSubmit}>
          <FormGroup
            label="管理账号"
            labelInfo="(必填)"
            helperText={
              cleanUser
                ? `Matrix ID 将生成为 @${cleanUser}:${serverName}`
                : '3-64 位小写字母、数字或 . _ = -'
            }
            intent={cleanUser && !usernameValid ? Intent.DANGER : Intent.NONE}
          >
            <InputGroup
              leftIcon="user"
              placeholder="例如: admin"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
            />
          </FormGroup>

          <FormGroup label="显示名称" labelInfo="(可选)">
            <InputGroup
              leftIcon="id-number"
              placeholder="系统管理员"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </FormGroup>

          <FormGroup label="所属部门" labelInfo="(可选)">
            <InputGroup
              leftIcon="office"
              placeholder="例如: 安全与运维部"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
            />
          </FormGroup>

          <FormGroup
            label="密码"
            labelInfo={`(至少 ${minPwdLen} 位)`}
            intent={password && !passwordValid ? Intent.WARNING : Intent.NONE}
          >
            <InputGroup
              leftIcon="lock"
              type="password"
              placeholder={`请输入至少 ${minPwdLen} 位密码`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </FormGroup>

          <FormGroup
            label="确认密码"
            labelInfo="(必填)"
            helperText={confirmPassword && !confirmMatches ? '两次输入的密码不一致' : undefined}
            intent={confirmPassword && !confirmMatches ? Intent.DANGER : Intent.NONE}
          >
            <InputGroup
              leftIcon="lock"
              type="password"
              placeholder="请再次输入密码"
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
            text="创建管理员账号"
          />
        </form>

        <div className="admin-auth-footer">
          <span>该引导仅可执行一次</span>
          <a href="/">返回 IM 客户端</a>
        </div>
      </Card>
    </div>
  );
}

// ==================== Admin Login Page (/admin) ====================

function LoginPage({ bootstrapInfo, initialUsername, bannerMessage, onLoginSuccess }) {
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
      setError('请输入管理员账号与密码');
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
        adminApi.logout(loginRes.access_token).catch(() => {});
        if (meErr.status === 403) {
          setError('该账号不具备管理员 (ADMIN) 权限，已拒绝登录并记录安全审计');
        } else {
          setError(meErr.message || '校验管理员身份失败');
        }
      }
    } catch (err) {
      if (err.status === 429 && err.retryAfterMs) {
        setError(`触发安全限流或失败锁定，请在 ${formatRemainingMs(err.retryAfterMs)} 后重试`);
      } else {
        setError(err.message || '登录失败');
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
            <h1 className="admin-auth-title">Enterprise IM 管理后台</h1>
            <p className="admin-auth-subtitle">需要 ADMIN 角色权限 · Homeserver: {serverName}</p>
          </div>
        </div>

        {bannerMessage && (
          <Callout intent={Intent.SUCCESS} icon="tick-circle" style={{ marginBottom: '14px', fontSize: '13px' }}>
            {bannerMessage}
          </Callout>
        )}

        {error && (
          <Callout intent={Intent.DANGER} icon="error" style={{ marginBottom: '14px', fontSize: '13px' }}>
            {error}
          </Callout>
        )}

        <form onSubmit={handleSubmit}>
          <FormGroup label="管理员账号">
            <InputGroup
              leftIcon="user"
              placeholder="输入用户名或 @user:im.local"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
            />
          </FormGroup>

          <FormGroup label="密码">
            <InputGroup
              leftIcon="lock"
              type="password"
              placeholder="请输入密码"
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
            text="登录管理后台"
          />
        </form>

        <div className="admin-auth-footer">
          <span>所有管理请求均受 Bearer 鉴权与审计保护</span>
          <a href="/">前往 IM 客户端</a>
        </div>
      </Card>
    </div>
  );
}

// ==================== Overview Tab ====================

function OverviewPanel({ token, onAuthExpired, notify }) {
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
      notify(err.message || '加载系统概览失败', Intent.DANGER, 'error');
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
        title="无法获取系统概览"
        action={<Button icon="refresh" onClick={load} text="重试" />}
      />
    );
  }

  return (
    <div>
      <div className="admin-section-header">
        <h2 className="admin-section-title">系统运行概览</h2>
        <Button icon="refresh" loading={loading} onClick={load} text="刷新数据" />
      </div>

      <div className="admin-kpi-grid">
        <Card elevation={Elevation.ONE} className="admin-kpi-card">
          <div className="admin-kpi-label">
            <span>企业账号总数</span>
            <Icon icon="people" intent={Intent.PRIMARY} />
          </div>
          <div className="admin-kpi-value">{data.users?.total ?? 0}</div>
          <div className="admin-kpi-sub">
            活跃 {data.users?.active ?? 0} · 禁用 {data.users?.disabled ?? 0} · 管理员 {data.users?.admins ?? 0}
          </div>
        </Card>

        <Card elevation={Elevation.ONE} className="admin-kpi-card">
          <div className="admin-kpi-label">
            <span>在线设备与长轮询</span>
            <Icon icon="desktop" intent={Intent.SUCCESS} />
          </div>
          <div className="admin-kpi-value">{data.devices?.total ?? 0}</div>
          <div className="admin-kpi-sub">
            有效 Token {data.devices?.active_tokens ?? 0} · 本节点活跃 /sync {data.runtime?.active_sync_longpolls ?? 0}
          </div>
        </Card>

        <Card elevation={Elevation.ONE} className="admin-kpi-card">
          <div className="admin-kpi-label">
            <span>会话房间与事件量</span>
            <Icon icon="chat" intent={Intent.PRIMARY} />
          </div>
          <div className="admin-kpi-value">{data.rooms?.total ?? 0}</div>
          <div className="admin-kpi-sub">
            单聊 {data.rooms?.direct ?? 0} / 群聊 {data.rooms?.group ?? 0} · 热事件 {data.events?.hot_count ?? 0} / 归档 {data.events?.archived_count ?? 0}
          </div>
        </Card>

        <Card elevation={Elevation.ONE} className="admin-kpi-card">
          <div className="admin-kpi-label">
            <span>媒体存储与安全审计</span>
            <Icon icon="shield" intent={Intent.WARNING} />
          </div>
          <div className="admin-kpi-value">{formatBytes(data.media?.total_bytes)}</div>
          <div className="admin-kpi-sub">
            媒体文件 {data.media?.file_count ?? 0} 个 · 近 24h 审计 {data.audit?.last_24h_logs ?? 0} / 总计 {data.audit?.total_logs ?? 0}
          </div>
        </Card>
      </div>

      <Card elevation={Elevation.ONE}>
        <div className="admin-section-header" style={{ marginBottom: '12px' }}>
          <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>集群与安全策略状态</h3>
          <Tag intent={data.runtime?.cluster_mode === 'hazelcast' ? Intent.SUCCESS : Intent.NONE} minimal>
            模式: {data.runtime?.cluster_mode || 'local'}
          </Tag>
        </div>
        <div className="admin-runtime-grid">
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">Homeserver 域名</div>
            <div className="admin-runtime-val admin-mono">{data.runtime?.server_name}</div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">当前节点 ID</div>
            <div className="admin-runtime-val admin-mono">{data.runtime?.node_id}</div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">集群 Leader 节点</div>
            <div className="admin-runtime-val">
              <Tag intent={data.runtime?.cluster_leader ? Intent.SUCCESS : Intent.NONE} minimal>
                {data.runtime?.cluster_leader ? 'Leader' : 'Member'}
              </Tag>
            </div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">1v1 单聊自动入房 (dm-auto-join)</div>
            <div className="admin-runtime-val">
              <Tag intent={data.runtime?.dm_auto_join ? Intent.PRIMARY : Intent.NONE} minimal>
                {data.runtime?.dm_auto_join ? '已开启 (自动 join)' : '已关闭 (标准 invite)'}
              </Tag>
            </div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">群聊自动入房 (group-auto-join)</div>
            <div className="admin-runtime-val">
              <Tag intent={data.runtime?.group_auto_join ? Intent.PRIMARY : Intent.NONE} minimal>
                {data.runtime?.group_auto_join ? '已开启 (免点接受)' : '已关闭 (标准 invite)'}
              </Tag>
            </div>
          </div>
          <div className="admin-runtime-item">
            <div className="admin-runtime-key">开放自助注册 (registration-enabled)</div>
            <div className="admin-runtime-val">
              <Tag intent={data.runtime?.registration_enabled ? Intent.WARNING : Intent.SUCCESS} minimal>
                {data.runtime?.registration_enabled ? '已开放' : '已关闭（仅管理员建号）'}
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
      notify(err.message || '加载用户列表失败', Intent.DANGER, 'error');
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
      notify('用户名须为 3-64 位小写字母、数字或 . _ = -', Intent.WARNING, 'warning-sign');
      return;
    }
    if (createForm.password.length < minPwdLen) {
      notify(`密码长度不能少于 ${minPwdLen} 位`, Intent.WARNING, 'warning-sign');
      return;
    }
    if (createForm.password !== createForm.confirmPassword) {
      notify('两次输入的密码不一致', Intent.WARNING, 'warning-sign');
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
      notify(`已创建用户 ${res.user_id}`, Intent.SUCCESS, 'tick-circle');
      setCreateOpen(false);
      setCreateForm({ username: '', displayName: '', department: '', role: 'USER', password: '', confirmPassword: '' });
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || '创建用户失败', Intent.DANGER, 'error');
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
      notify(`已更新用户 ${editUser.user_id}`, Intent.SUCCESS, 'tick-circle');
      setEditUser(null);
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || '更新用户失败', Intent.DANGER, 'error');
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
          ? `已禁用 ${toggleConfirmUser.user_id} 并吊销其全端设备与令牌`
          : `已重新启用 ${toggleConfirmUser.user_id}`,
        Intent.SUCCESS,
        'tick-circle'
      );
      setToggleConfirmUser(null);
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || '操作失败', Intent.DANGER, 'error');
    } finally {
      setToggleBusy(false);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (!resetTarget) return;
    if (resetForm.newPassword.length < minPwdLen) {
      notify(`新密码长度不能少于 ${minPwdLen} 位`, Intent.WARNING, 'warning-sign');
      return;
    }
    if (resetForm.newPassword !== resetForm.confirmPassword) {
      notify('两次输入的新密码不一致', Intent.WARNING, 'warning-sign');
      return;
    }
    setResetBusy(true);
    try {
      await adminApi.resetPassword(token, resetTarget.user_id, {
        newPassword: resetForm.newPassword,
        logoutDevices: resetForm.logoutDevices
      });
      notify(`已重置 ${resetTarget.user_id} 的密码`, Intent.SUCCESS, 'tick-circle');
      setResetTarget(null);
      setResetForm({ newPassword: '', confirmPassword: '', logoutDevices: true });
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || '重置密码失败', Intent.DANGER, 'error');
    } finally {
      setResetBusy(false);
    }
  };

  const handleUnlock = async (userId) => {
    try {
      await adminApi.unlockUser(token, userId);
      notify(`已解除 ${userId} 的防爆破登录锁定`, Intent.SUCCESS, 'unlock');
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || '解锁失败', Intent.DANGER, 'error');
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
      notify(err.message || '加载设备列表失败', Intent.DANGER, 'error');
    } finally {
      setDevicesLoading(false);
    }
  };

  const handleRevokeDevice = async (deviceId) => {
    if (!deviceDrawerUser) return;
    try {
      await adminApi.revokeUserDevice(token, deviceDrawerUser.user_id, deviceId);
      notify(`已吊销设备 ${deviceId}`, Intent.SUCCESS, 'tick-circle');
      const res = await adminApi.getUserDevices(token, deviceDrawerUser.user_id);
      setUserDevices(res.devices || []);
      loadUsers();
    } catch (err) {
      if (err.status === 401) return onAuthExpired();
      notify(err.message || '吊销设备失败', Intent.DANGER, 'error');
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const isSelfEditing = editUser && editUser.user_id === adminMe?.user_id;

  return (
    <div>
      <div className="admin-section-header">
        <h2 className="admin-section-title">用户与权限管理</h2>
        <Button intent={Intent.PRIMARY} icon="new-person" text="新建用户" onClick={() => setCreateOpen(true)} />
      </div>

      <form className="admin-toolbar admin-toolbar-sticky" onSubmit={handleSearchSubmit}>
        <InputGroup
          className="admin-toolbar-grow"
          leftIcon="search"
          placeholder="搜索账号、显示名称或部门..."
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
            { value: '', label: '全部状态' },
            { value: 'false', label: '正常启用' },
            { value: 'true', label: '已禁用' }
          ]}
        />

        <HTMLSelect
          value={roleFilter}
          onChange={(e) => {
            setRoleFilter(e.target.value);
            setPage(0);
          }}
          options={[
            { value: '', label: '全部角色' },
            { value: 'ADMIN', label: '管理员 (ADMIN)' },
            { value: 'USER', label: '普通员工 (USER)' }
          ]}
        />

        <Button type="submit" intent={Intent.PRIMARY} icon="search" text="查询" />
        <Button icon="refresh" loading={loading} onClick={loadUsers} text="刷新" />
      </form>

      <Card elevation={Elevation.ONE} className="admin-table-card">
        <div className="admin-table-scroll">
          {loading && users.length === 0 ? (
            <div className="admin-loading-center">
              <Spinner size={32} />
            </div>
          ) : users.length === 0 ? (
            <div style={{ padding: '42px 16px' }}>
              <NonIdealState icon="people" title="未找到匹配的用户" description="请调整搜索条件或点击右上角新建用户。" />
            </div>
          ) : (
            <HTMLTable bordered striped interactive className="admin-table">
              <thead>
                <tr>
                  <th>Matrix User ID</th>
                  <th>显示名称</th>
                  <th>部门</th>
                  <th>角色</th>
                  <th>状态</th>
                  <th>活跃设备</th>
                  <th>创建时间</th>
                  <th style={{ width: '320px' }}>操作</th>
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
                          <Tag intent={Intent.PRIMARY} minimal style={{ marginLeft: '6px' }}>
                            当前
                          </Tag>
                        )}
                      </td>
                      <td>{u.display_name || '-'}</td>
                      <td>{u.department || <span className="admin-muted">未分配</span>}</td>
                      <td>
                        <Tag intent={u.role === 'ADMIN' ? Intent.PRIMARY : Intent.NONE} minimal>
                          {u.role}
                        </Tag>
                      </td>
                      <td>
                        <div className="admin-status-tags">
                          <Tag intent={u.disabled ? Intent.DANGER : Intent.SUCCESS} minimal>
                            {u.disabled ? '已禁用' : '正常'}
                          </Tag>
                          {u.locked && (
                            <Tag intent={Intent.WARNING} icon="lock" title={`剩余 ${formatRemainingMs(u.lockout_remaining_ms)}`}>
                              已锁定
                            </Tag>
                          )}
                        </div>
                      </td>
                      <td>
                        <Button
                          variant="minimal"
                          size="small"
                          icon="desktop"
                          text={`${u.device_count ?? 0} 台`}
                          onClick={() => openDevicesDrawer(u)}
                        />
                      </td>
                      <td className="admin-muted">{formatDateTime(u.created_at)}</td>
                      <td>
                        <ButtonGroup minimal>
                          <Button size="small" icon="edit" text="编辑" onClick={() => openEditDialog(u)} />
                          <Button
                            size="small"
                            icon="key"
                            text="重置密码"
                            onClick={() => {
                              setResetTarget(u);
                              setResetForm({ newPassword: '', confirmPassword: '', logoutDevices: true });
                            }}
                          />
                          <Button
                            size="small"
                            icon="unlock"
                            intent={u.locked ? Intent.WARNING : Intent.NONE}
                            text="解锁"
                            onClick={() => handleUnlock(u.user_id)}
                          />
                          <Button
                            size="small"
                            disabled={isSelf}
                            icon={u.disabled ? 'tick-circle' : 'ban-circle'}
                            intent={u.disabled ? Intent.SUCCESS : Intent.DANGER}
                            text={u.disabled ? '启用' : '禁用'}
                            title={isSelf ? '不能禁用当前管理员自身' : undefined}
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
            共 <strong>{total}</strong> 名用户 · 第 {page + 1} / {totalPages} 页
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <HTMLSelect
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(0);
              }}
              options={[
                { value: 10, label: '10 条/页' },
                { value: 20, label: '20 条/页' },
                { value: 50, label: '50 条/页' }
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
        title="新建企业用户"
        icon="new-person"
        canOutsideClickClose={false}
      >
        <form onSubmit={handleCreateUser}>
          <DialogBody>
            <FormGroup
              label="用户名"
              labelInfo="(必填)"
              helperText={
                createForm.username.trim()
                  ? `将创建 @${createForm.username.trim().toLowerCase()}:${serverName}`
                  : '3-64 位小写字母、数字或 . _ = -'
              }
            >
              <InputGroup
                leftIcon="user"
                placeholder="例如: zhangsan"
                value={createForm.username}
                onChange={(e) => setCreateForm((f) => ({ ...f, username: e.target.value }))}
              />
            </FormGroup>

            <FormGroup label="显示名称">
              <InputGroup
                leftIcon="id-number"
                placeholder="例如: 张三"
                value={createForm.displayName}
                onChange={(e) => setCreateForm((f) => ({ ...f, displayName: e.target.value }))}
              />
            </FormGroup>

            <FormGroup label="部门">
              <InputGroup
                leftIcon="office"
                placeholder="例如: 研发部"
                value={createForm.department}
                onChange={(e) => setCreateForm((f) => ({ ...f, department: e.target.value }))}
              />
            </FormGroup>

            <FormGroup label="角色">
              <HTMLSelect
                fill
                value={createForm.role}
                onChange={(e) => setCreateForm((f) => ({ ...f, role: e.target.value }))}
                options={[
                  { value: 'USER', label: '普通用户 (USER)' },
                  { value: 'ADMIN', label: '管理员 (ADMIN)' }
                ]}
              />
            </FormGroup>

            <FormGroup label="初始密码" labelInfo={`(至少 ${minPwdLen} 位)`}>
              <InputGroup
                leftIcon="lock"
                type="password"
                value={createForm.password}
                onChange={(e) => setCreateForm((f) => ({ ...f, password: e.target.value }))}
              />
            </FormGroup>

            <FormGroup label="确认密码" labelInfo="(必填)">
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
                <Button text="取消" disabled={createBusy} onClick={() => setCreateOpen(false)} />
                <Button type="submit" intent={Intent.PRIMARY} loading={createBusy} text="创建用户" />
              </>
            }
          />
        </form>
      </Dialog>

      {/* Edit User Dialog */}
      <Dialog
        isOpen={Boolean(editUser)}
        onClose={() => !editBusy && setEditUser(null)}
        title={`编辑用户 ${editUser?.user_id || ''}`}
        icon="edit"
        canOutsideClickClose={false}
      >
        <form onSubmit={handleUpdateUser}>
          <DialogBody>
            {isSelfEditing && (
              <Callout intent={Intent.WARNING} icon="info-sign" style={{ marginBottom: '12px', fontSize: '12px' }}>
                当前正在编辑你自己的管理员账号，系统禁止管理员自行降级或停用自身。
              </Callout>
            )}
            <FormGroup label="显示名称">
              <InputGroup
                value={editForm.displayName}
                onChange={(e) => setEditForm((f) => ({ ...f, displayName: e.target.value }))}
              />
            </FormGroup>
            <FormGroup label="部门">
              <InputGroup
                value={editForm.department}
                onChange={(e) => setEditForm((f) => ({ ...f, department: e.target.value }))}
              />
            </FormGroup>
            <FormGroup label="角色">
              <HTMLSelect
                fill
                disabled={isSelfEditing}
                value={editForm.role}
                onChange={(e) => setEditForm((f) => ({ ...f, role: e.target.value }))}
                options={[
                  { value: 'USER', label: '普通用户 (USER)' },
                  { value: 'ADMIN', label: '管理员 (ADMIN)' }
                ]}
              />
            </FormGroup>
            <Switch
              disabled={isSelfEditing}
              checked={editForm.disabled}
              label="禁用该账号（开启后将立即吊销其全部设备与 Access Token）"
              onChange={(e) => setEditForm((f) => ({ ...f, disabled: e.target.checked }))}
            />
          </DialogBody>
          <DialogFooter
            actions={
              <>
                <Button text="取消" disabled={editBusy} onClick={() => setEditUser(null)} />
                <Button type="submit" intent={Intent.PRIMARY} loading={editBusy} text="保存修改" />
              </>
            }
          />
        </form>
      </Dialog>

      {/* Reset Password Dialog */}
      <Dialog
        isOpen={Boolean(resetTarget)}
        onClose={() => !resetBusy && setResetTarget(null)}
        title={`重置密码 · ${resetTarget?.user_id || ''}`}
        icon="key"
        canOutsideClickClose={false}
      >
        <form onSubmit={handleResetPassword}>
          <DialogBody>
            <FormGroup label="新密码" labelInfo={`(至少 ${minPwdLen} 位)`}>
              <InputGroup
                leftIcon="lock"
                type="password"
                value={resetForm.newPassword}
                onChange={(e) => setResetForm((f) => ({ ...f, newPassword: e.target.value }))}
                autoFocus
              />
            </FormGroup>
            <FormGroup label="确认新密码">
              <InputGroup
                leftIcon="lock"
                type="password"
                value={resetForm.confirmPassword}
                onChange={(e) => setResetForm((f) => ({ ...f, confirmPassword: e.target.value }))}
              />
            </FormGroup>
            <Switch
              checked={resetForm.logoutDevices}
              label="重置后踢出该用户所有已登录设备（同时自动清除登录失败锁定）"
              onChange={(e) => setResetForm((f) => ({ ...f, logoutDevices: e.target.checked }))}
            />
          </DialogBody>
          <DialogFooter
            actions={
              <>
                <Button text="取消" disabled={resetBusy} onClick={() => setResetTarget(null)} />
                <Button type="submit" intent={Intent.WARNING} loading={resetBusy} text="确认重置" />
              </>
            }
          />
        </form>
      </Dialog>

      {/* Enable / Disable Confirm Alert */}
      <Alert
        isOpen={Boolean(toggleConfirmUser)}
        cancelButtonText="取消"
        confirmButtonText={toggleConfirmUser?.disabled ? '确认启用' : '确认禁用'}
        intent={toggleConfirmUser?.disabled ? Intent.SUCCESS : Intent.DANGER}
        icon={toggleConfirmUser?.disabled ? 'tick-circle' : 'ban-circle'}
        loading={toggleBusy}
        onCancel={() => setToggleConfirmUser(null)}
        onConfirm={handleConfirmToggleDisabled}
      >
        {toggleConfirmUser?.disabled ? (
          <p>
            确定重新启用账号 <strong>{toggleConfirmUser.user_id}</strong> 吗？启用后该用户可重新使用密码登录。
          </p>
        ) : (
          <p>
            确定禁用账号 <strong>{toggleConfirmUser?.user_id}</strong> 吗？禁用后将<strong>立即吊销其所有设备、Access Token 与 E2EE 一次性密钥</strong>，并阻止新登录。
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
        title={`设备管理 · ${deviceDrawerUser?.user_id || ''}`}
      >
        <div className="admin-drawer-body">
          {devicesLoading ? (
            <div className="admin-loading-center">
              <Spinner size={28} />
            </div>
          ) : userDevices.length === 0 ? (
            <NonIdealState icon="desktop" title="暂无活跃设备" description="该用户当前未登录任何终端设备。" />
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
                          {d.display_name || '未命名设备'}
                        </div>
                      </div>
                      <Button
                        size="small"
                        variant="minimal"
                        intent={Intent.DANGER}
                        icon="trash"
                        text="踢出"
                        disabled={isCurrentAdminDev}
                        title={isCurrentAdminDev ? '不能吊销当前正在使用的管理会话设备' : '立即吊销该设备与密钥'}
                        onClick={() => handleRevokeDevice(d.device_id)}
                      />
                    </div>
                    <Divider style={{ margin: '8px 0' }} />
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }}>
                      <Tag minimal intent={d.has_e2ee_keys ? Intent.SUCCESS : Intent.WARNING}>
                        {d.has_e2ee_keys ? 'E2EE 公钥已上报' : '无 E2EE 公钥'}
                      </Tag>
                      <Tag minimal intent={Intent.NONE}>
                        有效 Token: {d.active_tokens ?? 0}
                      </Tag>
                      {isCurrentAdminDev && (
                        <Tag minimal intent={Intent.PRIMARY}>
                          当前管理会话
                        </Tag>
                      )}
                    </div>
                    <div className="admin-muted">最近活跃：{formatDateTime(d.last_seen_ts)}</div>
                    <div className="admin-muted">创建于：{formatDateTime(d.created_at)}</div>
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
      notify(err.message || '加载审计日志失败', Intent.DANGER, 'error');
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
        <h2 className="admin-section-title">安全与操作审计日志</h2>
        <Button icon="refresh" loading={loading} onClick={loadLogs} text="刷新" />
      </div>

      <form className="admin-toolbar admin-toolbar-sticky" onSubmit={handleFilterSubmit}>
        <InputGroup
          leftIcon="user"
          placeholder="操作人 (如 admin)"
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          style={{ width: '170px' }}
        />

        <HTMLSelect
          value={action}
          onChange={(e) => setAction(e.target.value)}
          options={AUDIT_ACTION_OPTIONS}
        />

        <HTMLSelect
          value={outcome}
          onChange={(e) => setOutcome(e.target.value)}
          options={[
            { value: '', label: '全部结果' },
            { value: 'SUCCESS', label: 'SUCCESS' },
            { value: 'FAILED', label: 'FAILED' },
            { value: 'DENIED', label: 'DENIED' }
          ]}
        />

        <InputGroup
          leftIcon="locate"
          placeholder="目标 ID (用户/房间/IP)"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          style={{ width: '180px' }}
        />

        <input
          type="datetime-local"
          className="admin-date-input"
          title="起始时间"
          value={sinceInput}
          onChange={(e) => setSinceInput(e.target.value)}
        />
        <span className="admin-muted">至</span>
        <input
          type="datetime-local"
          className="admin-date-input"
          title="截止时间"
          value={untilInput}
          onChange={(e) => setUntilInput(e.target.value)}
        />

        <Button type="submit" intent={Intent.PRIMARY} icon="filter" text="筛选" />
        <Button icon="reset" text="重置" onClick={handleResetFilters} />
      </form>

      <Card elevation={Elevation.ONE} className="admin-table-card">
        <div className="admin-table-scroll">
          {loading && items.length === 0 ? (
            <div className="admin-loading-center">
              <Spinner size={32} />
            </div>
          ) : items.length === 0 ? (
            <div style={{ padding: '42px 16px' }}>
              <NonIdealState icon="history" title="暂无匹配的审计记录" />
            </div>
          ) : (
            <HTMLTable bordered striped interactive className="admin-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作人</th>
                  <th>客户端 IP</th>
                  <th>动作</th>
                  <th>目标</th>
                  <th>结果</th>
                  <th>详情</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} onClick={() => setSelectedLog(item)} style={{ cursor: 'pointer' }}>
                    <td className="admin-muted" style={{ whiteSpace: 'nowrap' }}>
                      {formatDateTime(item.created_at)}
                    </td>
                    <td>
                      <div className="admin-mono">{item.actor_user_id || '(匿名)'}</div>
                      {item.actor_device_id && <div className="admin-muted admin-mono">{item.actor_device_id}</div>}
                    </td>
                    <td className="admin-mono">{item.client_ip || '-'}</td>
                    <td>
                      <Tag minimal className="admin-mono">
                        {item.action}
                      </Tag>
                    </td>
                    <td>
                      {item.target_type && (
                        <Tag minimal intent={Intent.NONE} style={{ marginRight: '6px' }}>
                          {item.target_type}
                        </Tag>
                      )}
                      <span className="admin-mono">{item.target_id || '-'}</span>
                    </td>
                    <td>
                      <Tag intent={outcomeIntent(item.outcome)} minimal>
                        {item.outcome}
                      </Tag>
                    </td>
                    <td>
                      <Button
                        size="small"
                        variant="minimal"
                        icon="eye-open"
                        text="查看"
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
            共 <strong>{total}</strong> 条审计记录 · 第 {page + 1} / {totalPages} 页
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <HTMLSelect
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(0);
              }}
              options={[
                { value: 25, label: '25 条/页' },
                { value: 50, label: '50 条/页' },
                { value: 100, label: '100 条/页' }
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
        title="审计记录详情"
      >
        {selectedLog && (
          <div className="admin-drawer-body">
            <div className="admin-detail-list">
              <div className="admin-detail-label">审计 ID</div>
              <div className="admin-detail-val admin-mono">{selectedLog.id}</div>

              <div className="admin-detail-label">发生时间</div>
              <div className="admin-detail-val">{formatDateTime(selectedLog.created_at)}</div>

              <div className="admin-detail-label">操作动作</div>
              <div className="admin-detail-val">
                <Tag minimal className="admin-mono">{selectedLog.action}</Tag>
              </div>

              <div className="admin-detail-label">执行结果</div>
              <div className="admin-detail-val">
                <Tag intent={outcomeIntent(selectedLog.outcome)}>{selectedLog.outcome}</Tag>
              </div>

              <div className="admin-detail-label">操作人</div>
              <div className="admin-detail-val admin-mono">{selectedLog.actor_user_id || '(匿名)'}</div>

              <div className="admin-detail-label">操作设备</div>
              <div className="admin-detail-val admin-mono">{selectedLog.actor_device_id || '-'}</div>

              <div className="admin-detail-label">客户端 IP</div>
              <div className="admin-detail-val admin-mono">{selectedLog.client_ip || '-'}</div>

              <div className="admin-detail-label">目标类型</div>
              <div className="admin-detail-val">{selectedLog.target_type || '-'}</div>

              <div className="admin-detail-label">目标标识</div>
              <div className="admin-detail-val admin-mono">{selectedLog.target_id || '-'}</div>
            </div>

            <Divider />

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '12px' }}>
              <strong style={{ fontSize: '13px' }}>扩展详情 (detail_json)</strong>
              <Button
                size="small"
                variant="minimal"
                icon="duplicate"
                text="复制 JSON"
                onClick={() => {
                  navigator.clipboard?.writeText(JSON.stringify(selectedLog, null, 2));
                  notify('已复制审计记录 JSON', Intent.PRIMARY, 'clipboard');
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
      notify(err.message || '加载房间列表失败', Intent.DANGER, 'error');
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
        <h2 className="admin-section-title">房间元数据视图</h2>
        <Button icon="refresh" loading={loading} onClick={loadRooms} text="刷新" />
      </div>

      <Callout intent={Intent.NONE} icon="lock" style={{ marginBottom: '14px', fontSize: '12px' }}>
        端到端加密（E2EE）保护生效中：管理后台仅展示房间统计元数据，不解析也不提供任何加密聊天正文内容。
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
          placeholder="搜索 Room ID 或创建者..."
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
            { value: '', label: '全部类型' },
            { value: 'true', label: '1v1 单聊' },
            { value: 'false', label: '群聊房间' }
          ]}
        />
        <Button type="submit" intent={Intent.PRIMARY} icon="search" text="查询" />
      </form>

      <Card elevation={Elevation.ONE} className="admin-table-card">
        <div className="admin-table-scroll">
          {loading && rooms.length === 0 ? (
            <div className="admin-loading-center">
              <Spinner size={32} />
            </div>
          ) : rooms.length === 0 ? (
            <div style={{ padding: '42px 16px' }}>
              <NonIdealState icon="chat" title="暂无房间数据" />
            </div>
          ) : (
            <HTMLTable bordered striped className="admin-table">
              <thead>
                <tr>
                  <th>Room ID</th>
                  <th>类型</th>
                  <th>创建者</th>
                  <th>已加入成员</th>
                  <th>待接受邀请</th>
                  <th>热表事件数</th>
                  <th>创建时间</th>
                </tr>
              </thead>
              <tbody>
                {rooms.map((r) => (
                  <tr key={r.room_id}>
                    <td className="admin-mono">{r.room_id}</td>
                    <td>
                      <Tag minimal intent={r.is_direct ? Intent.PRIMARY : Intent.SUCCESS}>
                        {r.is_direct ? '单聊' : '群聊'}
                      </Tag>
                    </td>
                    <td className="admin-mono">{r.creator}</td>
                    <td>{r.joined_count}</td>
                    <td>{r.invited_count}</td>
                    <td>{r.event_count}</td>
                    <td className="admin-muted">{formatDateTime(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </HTMLTable>
          )}
        </div>

        <div className="admin-pagination">
          <span>
            共 <strong>{total}</strong> 个房间 · 第 {page + 1} / {totalPages} 页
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
  const [stage, setStage] = useState('checking'); // 'checking' | 'setup' | 'login' | 'console'
  const [bootstrapInfo, setBootstrapInfo] = useState(null);
  const [bootError, setBootError] = useState('');
  const [loginPrefillUser, setLoginPrefillUser] = useState('');
  const [loginBanner, setLoginBanner] = useState('');

  const [session, setSession] = useState(null);
  const [adminMe, setAdminMe] = useState(null);
  const [activeTab, setActiveTab] = useState('users');
  const [toasts, setToasts] = useState([]);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback((message, intent = Intent.PRIMARY, icon = 'info-sign') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, intent, icon }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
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
      setBootError(err.message || '无法连接后端服务');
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
    notify('管理员登录会话已过期，请重新登录', Intent.WARNING, 'warning-sign');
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
      adminApi.logout(curToken).catch(() => {});
    }
    notify('已安全退出管理后台', Intent.PRIMARY, 'log-out');
  };

  if (stage === 'checking') {
    return (
      <div className="admin-auth-shell">
        <Card elevation={Elevation.THREE} className="admin-auth-card" style={{ textAlign: 'center' }}>
          {bootError ? (
            <NonIdealState
              icon="offline"
              title="连接服务端失败"
              description={bootError}
              action={<Button intent={Intent.PRIMARY} icon="refresh" text="重新检测" onClick={initFlow} />}
            />
          ) : (
            <div style={{ padding: '24px 0' }}>
              <Spinner size={36} />
              <p style={{ marginTop: '14px', color: '#5f6b7c', fontSize: '13px' }}>
                正在检测系统管理员初始化状态...
              </p>
            </div>
          )}
        </Card>
      </div>
    );
  }

  if (stage === 'setup') {
    return (
      <>
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
        <SetupPage
          bootstrapInfo={bootstrapInfo}
          onSetupComplete={(createdUsername) => {
            setBootstrapInfo((prev) => ({ ...(prev || {}), initialized: true }));
            setLoginPrefillUser(createdUsername);
            setLoginBanner(`管理员账号 "${createdUsername}" 创建成功，请使用该账号登录管理后台。`);
            replaceAdminUrl('/admin');
            setStage('login');
          }}
        />
      </>
    );
  }

  if (stage === 'login') {
    return (
      <>
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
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
            notify(`欢迎回来，${profile.display_name || profile.user_id}`, Intent.SUCCESS, 'tick-circle');
          }}
        />
      </>
    );
  }

  return (
    <div className="admin-console">
      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      <Navbar fixedToTop style={{zIndex:100}}>
        <NavbarGroup align={Alignment.START}>
          <NavbarHeading className="admin-navbar-brand">
            <img src="/assets/logo.png" alt="Logo" className="admin-navbar-logo" />
            <span>Enterprise IM 管理后台</span>
          </NavbarHeading>
          <NavbarDivider />
          <Tabs
            id="admin-nav-tabs"
            selectedTabId={activeTab}
            onChange={(tabId) => setActiveTab(String(tabId))}
            large={false}
          >
            <Tab id="overview" title="系统概览" icon="dashboard" />
            <Tab id="users" title="用户管理" icon="people" />
            <Tab id="audit" title="审计日志" icon="history" />
            <Tab id="rooms" title="房间视图" icon="chat" />
          </Tabs>
        </NavbarGroup>

        <NavbarGroup align={Alignment.END} className="admin-navbar-user">
          <Tag intent={Intent.PRIMARY} minimal icon="user">
            {adminMe?.display_name || adminMe?.username} ({adminMe?.user_id})
          </Tag>
          <Button variant="minimal" size="small" icon="chat" text="IM 客户端" onClick={() => window.open('/', '_blank')} />
          <Button variant="minimal" size="small" intent={Intent.DANGER} icon="log-out" text="退出" onClick={handleLogout} />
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
