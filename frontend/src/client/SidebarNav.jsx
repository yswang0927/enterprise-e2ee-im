import React from 'react';
import { Button, Icon, Intent, Tag, Tooltip, Position } from '@blueprintjs/core';

export default function SidebarNav({
  me,
  profile,
  avatarObjectUrl,
  syncState,
  activeNav,
  onSelectNav,
  totalUnread,
  onOpenProfile,
  onOpenSearch,
  onOpenSettings,
  onSwitchAccount,
  onLogout
}) {
  const initial = (profile?.displayname || me?.userId || '?').replace(/^@/, '').charAt(0).toUpperCase();
  const isOnline = syncState === 'SYNCING' || syncState === 'PREPARED';

  return (
    <nav className="wc-rail bp6-dark">
      <div className="wc-rail-top">
        <Tooltip content={`${profile?.displayname || me?.userId} · 点击查看个人信息`} position={Position.RIGHT}>
          <div
            className="wc-avatar wc-avatar-clickable"
            onClick={onOpenProfile}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onOpenProfile?.();
            }}
          >
            {avatarObjectUrl ? <img src={avatarObjectUrl} alt="avatar" /> : initial}
            <span className={`wc-status-dot ${isOnline ? 'online' : 'offline'}`} />
          </div>
        </Tooltip>

        <Button
          variant="minimal"
          className={`wc-rail-btn ${activeNav === 'messages' ? 'active' : ''}`}
          intent={activeNav === 'messages' ? Intent.PRIMARY : Intent.NONE}
          onClick={() => onSelectNav('messages')}
          title="消息"
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="chat" size={18} />
            <span className="wc-rail-label">消息</span>
            {totalUnread > 0 && (
              <Tag round intent={Intent.DANGER} className="wc-rail-badge">
                {totalUnread > 99 ? '99+' : totalUnread}
              </Tag>
            )}
          </div>
        </Button>

        <Button
          variant="minimal"
          className={`wc-rail-btn ${activeNav === 'contacts' ? 'active' : ''}`}
          intent={activeNav === 'contacts' ? Intent.PRIMARY : Intent.NONE}
          onClick={() => onSelectNav('contacts')}
          title="通讯录"
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="people" size={18} />
            <span className="wc-rail-label">通讯录</span>
          </div>
        </Button>

        <Button
          variant="minimal"
          className="wc-rail-btn"
          onClick={onOpenSearch}
          title="搜索聊天记录 (Ctrl/Cmd + K)"
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="search" size={18} />
            <span className="wc-rail-label">搜索</span>
          </div>
        </Button>

        <Button
          variant="minimal"
          className="wc-rail-btn"
          onClick={onOpenSettings}
          title="诊断日志"
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="console" size={18} />
            <span className="wc-rail-label">日志</span>
          </div>
        </Button>
      </div>

      <div className="wc-rail-bottom">
        {!me?.memoryMode && (
          <Button
            variant="minimal"
            className="wc-rail-btn"
            onClick={onSwitchAccount}
            title="保留当前会话并切换账号"
          >
            <div className="wc-rail-btn-inner">
              <Icon icon="swap-horizontal" size={18} />
              <span className="wc-rail-label">切换</span>
            </div>
          </Button>
        )}
        <Button
          variant="minimal"
          intent={Intent.DANGER}
          className="wc-rail-btn danger"
          onClick={onLogout}
          title="退出并清理本设备加密缓存"
        >
          <div className="wc-rail-btn-inner">
            <Icon icon="power" size={18} />
            <span className="wc-rail-label">退出</span>
          </div>
        </Button>
      </div>
    </nav>
  );
}
