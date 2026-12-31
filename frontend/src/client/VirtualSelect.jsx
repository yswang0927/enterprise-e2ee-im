import React, { useState, useMemo, useRef } from 'react';
import { GroupedVirtuoso, Virtuoso } from 'react-virtuoso';
import {
  Button,
  Checkbox,
  InputGroup,
  Intent,
  NonIdealState,
  PopoverNext,
  PopoverAnimation,
  PopoverInteractionKind,
  PopoverNextPlacement,
  Tag,
  TagInput
} from '@blueprintjs/core';
import { useL10n } from '../l10n';

/**
 * 通用「虚拟化候选列表」选择器，支持单选与多选两种模式。
 *
 * 基于 TagInput（多选时的已选标签 + 搜索输入）、Popover（下拉定位）与
 * react-virtuoso（候选列表虚拟化）：
 * - multi=true：TagInput 承载已选 Tag 与搜索输入，可连续勾选、移除、清空；
 * - multi=false：按钮展示当前选中项，下拉内搜索，点选一项即选中并关闭。
 *
 * 提供 getGroup 时自动使用 GroupedVirtuoso 按组渲染，支持数千候选项。
 * selectedKeys（Set<string>）与 onChange（返回新 Set）为统一受控接口。
 */
export default function VirtualSelect({
  items = [],
  getKey,
  getLabel,
  getGroup,
  getSearchText,
  getMeta,
  renderItem,
  selectedKeys,
  onChange,
  multi = true,
  leftIcon = 'mugshot',
  placeholder,
  emptyText,
  listHeight = 260,
  disabled = false,
  allowClear = true,
  popoverProps = {}
}) {
  const { t } = useL10n();
  placeholder = placeholder ?? t('Search...');
  emptyText = emptyText ?? t('No matches');
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const popoverRef = useRef(null);
  const virtuosoRef = useRef(null);

  // 以 ref 保存回调，使调用方无需 memoize 每个 getter，useMemo 只依赖数据与搜索词
  const fns = useRef({});
  fns.current = { getKey, getLabel, getGroup, getSearchText, getMeta, renderItem };

  const byKey = useMemo(() => {
    const map = new Map();
    const keyOf = fns.current.getKey;
    for (const it of items) map.set(keyOf(it), it);
    return map;
  }, [items]);

  const { groups, groupCounts, flatItems } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const { getKey: keyOf, getLabel: labelOf, getGroup: groupOf, getSearchText: searchOf } = fns.current;
    const filtered = items.filter((it) => {
      if (!q) return true;
      const hay = [labelOf(it), groupOf?.(it) || '', searchOf?.(it) || ''].join(' ').toLowerCase();
      return hay.includes(q);
    });
    if (!groupOf) return { groups: [], groupCounts: [], flatItems: filtered };

    const map = new Map();
    for (const it of filtered) {
      const g = groupOf(it) || t('Ungrouped');
      if (!map.has(g)) map.set(g, []);
      map.get(g).push(it);
    }
    const groupNames = [];
    const counts = [];
    const flat = [];
    for (const [g, list] of map.entries()) {
      groupNames.push(g);
      counts.push(list.length);
      flat.push(...list);
    }
    return { groups: groupNames, groupCounts: counts, flatItems: flat };
  }, [items, query, t]);

  const selectedItems = useMemo(
    () => Array.from(selectedKeys).map((k) => byKey.get(k)).filter(Boolean),
    [selectedKeys, byKey]
  );

  const toggleKey = (key) => {
    let next;
    if (!multi) {
      // 单选：再次点击已选项可取消，否则替换为仅含该项的集合
      next = selectedKeys.has(key) ? new Set() : new Set([key]);
    } else {
      next = new Set(selectedKeys);
      if (next.has(key)) next.delete(key);
      else next.add(key);
    }
    onChange(next);
    if (!multi) {
      setIsOpen(false);
    } else {
      popoverRef.current?.reposition?.();
    }
  };

  const clearAll = () => {
    onChange(new Set());
    popoverRef.current?.reposition?.();
  };

  const handleInputChange = (e) => {
    setQuery(e.target.value);
    if (!isOpen) setIsOpen(true);
  };

  const renderRow = (item, index) => {
    if (!item) return null;
    const key = fns.current.getKey(item);
    const selected = selectedKeys.has(key);
    const toggle = () => toggleKey(key);
    if (fns.current.renderItem) {
      return fns.current.renderItem(item, { selected, toggle, index });
    }
    return (
      <div className="vms-row">
        <Checkbox
          checked={selected}
          onChange={toggle}
          style={{ marginBottom: 0, flex: 1 }}
          label={fns.current.getLabel(item)}
        />
        {fns.current.getMeta && <span className="vms-row-meta">{fns.current.getMeta(item)}</span>}
      </div>
    );
  };

  const listBody = flatItems.length === 0 ? (
    <div style={{ paddingTop: 24 }}>
      <NonIdealState icon="search" title={emptyText} />
    </div>
  ) : fns.current.getGroup ? (
    <GroupedVirtuoso
      ref={virtuosoRef}
      style={{ height: `${listHeight}px`, width: '100%' }}
      groupCounts={groupCounts}
      groupContent={(groupIndex) => (
        <div className="wc-dept-title wc-dept-sticky">
          <span>{groups[groupIndex] || ''}</span>
          <Tag minimal={true} round>{groupCounts[groupIndex] ?? 0}</Tag>
        </div>
      )}
      itemContent={(index) => renderRow(flatItems[index], index)}
    />
  ) : (
    <Virtuoso
      ref={virtuosoRef}
      style={{ height: `${listHeight}px`, width: '100%' }}
      data={flatItems}
      computeItemKey={(_idx, item) => (item ? fns.current.getKey(item) : _idx)}
      itemContent={(index, item) => renderRow(item, index)}
    />
  );

  const targetContent = () => {
    if (!multi) {
      const chosen = selectedItems[0] || null;
      return (
        <Button
          fill
          alignText="left"
          icon={leftIcon}
          endIcon="caret-down"
          disabled={disabled}
          text={chosen ? fns.current.getLabel(chosen) : placeholder}
          title={chosen ? fns.current.getGroup?.(chosen) : undefined}
        />
      );
    }
    return (
      <TagInput
        className="vms-taginput"
        fill
        disabled={disabled}
        leftIcon="search"
        inputProps={{ placeholder }}
        inputValue={query}
        onInputChange={handleInputChange}
        addOnBlur={false}
        addOnPaste={false}
        onAdd={() => false}
        values={selectedItems.map((it) => fns.current.getLabel(it))}
        onRemove={(_tag, index) => {
          const item = selectedItems[index];
          if (item) toggleKey(fns.current.getKey(item));
        }}
        tagProps={{ minimal: true, intent: Intent.PRIMARY }}
        rightElement={
          allowClear && selectedItems.length > 0 ? (
            <Button
              size="small"
              variant="minimal"
              icon="cross"
              title={t('Clear selection')}
              disabled={disabled}
              onClick={clearAll}
            />
          ) : undefined
        }
      />
    );
  };

  return (
    <PopoverNext
      ref={popoverRef}
      isOpen={isOpen}
      onInteraction={(nextOpen) => setIsOpen(nextOpen)}
      interactionKind={PopoverInteractionKind.CLICK}
      placement={PopoverNextPlacement.BOTTOM}
      enforceFocus={false}
      autoFocus={false}
      disabled={disabled}
      matchTargetWidth={true}
      arrow={false}
      animation={PopoverAnimation.MINIMAL}
      onOpened={() => {
        // 打开动画完成后重新校准 Virtuoso 视口，避免首帧测量偏小只渲染少量 item
        virtuosoRef.current?.scrollToIndex?.(0);
      }}
      {...popoverProps}
      renderTarget={({ isOpen: _isOpen, ref, ...targetProps }) => (
        <div ref={ref} {...targetProps}>
          {targetContent()}
        </div>
      )}
      content={
        <div className="vms-popover-content" onMouseDown={(e) => e.stopPropagation()}>
          {!multi && (
            <InputGroup
              leftIcon="search"
              placeholder={placeholder}
              value={query}
              onChange={handleInputChange}
              style={{ marginBottom: 6 }}
              autoFocus
            />
          )}
          {listBody}
        </div>
      }
    />
  );
}
