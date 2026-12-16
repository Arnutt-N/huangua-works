'use client';

import { ArrowDownWideNarrow, Inbox, PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Input } from '@/components/ui/field';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import type { ConversationFilter, ConversationSort } from '../_hooks/use-conversations';
import type { Conversation, MessageSearchResult } from '../_lib/types';
import { ConversationItem } from './conversation-item';
import { LineAvatar } from './line-avatar';
import { SearchResults } from './search-results';

function roomName(conv: Conversation): string {
  return conv.displayName ?? (conv.lineUserId ? `ผู้ใช้ LINE ${conv.lineUserId}` : 'ผู้ใช้ LINE');
}

const FILTER_CHIPS: { key: ConversationFilter; label: string }[] = [
  { key: 'all', label: 'ทั้งหมด' },
  { key: 'waiting', label: 'รอรับ' },
  { key: 'active', label: 'กำลังคุย' },
];

function SkeletonRows() {
  return (
    <div className="space-y-1 py-2" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="flex animate-pulse items-center gap-3 rounded-xl bg-surface-sunken p-3"
        >
          <div className="h-10 w-10 flex-none rounded-pill bg-border" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-3.5 w-2/3 rounded-sm bg-border" />
            <div className="h-3 w-full rounded-sm bg-border" />
          </div>
        </div>
      ))}
    </div>
  );
}

function CollapsedRoomRail({
  visible,
  loading,
  selectedId,
  onSelect,
  onExpand,
}: {
  visible: Conversation[];
  loading: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onExpand: () => void;
}) {
  return (
      <div className="flex h-full flex-col items-center gap-1 py-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onExpand}
              aria-label="แสดงรายการสนทนา"
              className="mb-1 inline-flex h-11 w-11 items-center justify-center rounded-md text-muted hover:bg-surface-sunken hover:text-ink"
            >
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">แสดงรายการสนทนา</TooltipContent>
        </Tooltip>
        <div className="flex w-full flex-1 flex-col gap-1 overflow-y-auto px-1.5">
          {loading
            ? [0, 1, 2].map((i) => (
                <div key={i} className="mx-auto h-10 w-10 animate-pulse rounded-pill bg-border" aria-hidden="true" />
              ))
            : visible.map((conv) => {
                const name = roomName(conv);
                const selected = selectedId === conv.id;
                return (
                  <Tooltip key={conv.id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => onSelect(conv.id)}
                        aria-label={name}
                        aria-current={selected ? 'true' : undefined}
                        className={cn(
                          'relative flex w-full items-center justify-center rounded-lg p-1.5',
                          selected ? 'bg-accent-sunken' : 'hover:bg-accent-sunken',
                        )}
                      >
                        <LineAvatar
                          src={conv.pictureUrl}
                          className="h-10 w-10 rounded-pill object-cover"
                          fallback={
                            <span
                              className={cn(
                                'inline-flex h-10 w-10 items-center justify-center rounded-pill text-sm font-bold',
                                selected ? 'bg-accent text-on-accent' : 'bg-accent-sunken text-accent-strong',
                              )}
                              aria-hidden="true"
                            >
                              {name.slice(0, 1).toUpperCase()}
                            </span>
                          }
                        />
                        {conv.unreadAdmin > 0 && (
                          <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-pill bg-danger" aria-hidden="true" />
                        )}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right">{name}</TooltipContent>
                  </Tooltip>
                );
              })}
        </div>
      </div>
  );
}

export function ConversationList({
  collapsed,
  onToggleCollapsed,
  visible,
  counts,
  loading,
  filter,
  setFilter,
  sort,
  setSort,
  query,
  setQuery,
  searchResults,
  searching,
  selectedId,
  slaBreachedIds,
  onSelect,
  onTogglePin,
  onToggleMute,
  onMarkRead,
  trimmed,
}: {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  visible: Conversation[];
  counts: { all: number; waiting: number; active: number };
  loading: boolean;
  filter: ConversationFilter;
  setFilter: (f: ConversationFilter) => void;
  sort: ConversationSort;
  setSort: (s: ConversationSort) => void;
  query: string;
  setQuery: (q: string) => void;
  searchResults: MessageSearchResult[];
  searching: boolean;
  selectedId: string | null;
  slaBreachedIds?: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  onToggleMute: (id: string, muted: boolean) => void;
  onMarkRead: (id: string) => void;
  trimmed?: boolean;
}) {
  const hasQuery = query.trim().length > 0;

  const rows = visible.map((conv) => (
    <ConversationItem
      key={conv.id}
      conversation={conv}
      isSelected={selectedId === conv.id}
      slaBreached={slaBreachedIds?.has(conv.id) ?? false}
      onSelect={onSelect}
      onTogglePin={onTogglePin}
      onToggleMute={onToggleMute}
      onMarkRead={onMarkRead}
    />
  ));

  return (
    <TooltipProvider delayDuration={300} skipDelayDuration={120}>
    <aside
      aria-label="การสนทนา LINE"
      className={cn(
        'flex-none flex-col overflow-hidden border-r border-border bg-surface-raised text-ink',
        collapsed ? 'hidden w-[4.5rem] md:flex' : 'w-full md:w-80',
        !collapsed && (selectedId ? 'hidden md:flex' : 'flex'),
      )}
    >
      {collapsed ? (
        <CollapsedRoomRail
          visible={visible}
          loading={loading}
          selectedId={selectedId}
          onSelect={onSelect}
          onExpand={onToggleCollapsed}
        />
      ) : (
      <div className="flex h-full flex-col">
        <div className="flex-none space-y-2.5 px-3 pb-3 pt-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-ink">Live Chat</h2>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onToggleCollapsed}
                  aria-label="ย่อรายการสนทนา"
                  className="hidden items-center justify-center rounded-md p-1.5 text-muted transition-colors duration-normal ease-out-expo hover:bg-surface-sunken hover:text-ink md:inline-flex"
                >
                  <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">ย่อรายการสนทนา</TooltipContent>
            </Tooltip>
          </div>
          <Input
            type="search"
            icon={Search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ค้นหาชื่อหรือข้อความ..."
            aria-label="ค้นหาการสนทนา"
          />

          {trimmed && (
            <p role="status" className="px-1 text-xs text-muted">
              แสดงเฉพาะรายการล่าสุด — ห้องที่เก่ากว่านี้อาจไม่แสดงในหน้านี้
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="กรองการสนทนา">
            {FILTER_CHIPS.map((chip) => {
              const count =
                chip.key === 'all'
                  ? counts.all
                  : chip.key === 'waiting'
                    ? counts.waiting
                    : counts.active;
              const active = filter === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setFilter(chip.key)}
                  aria-pressed={active}
                  className={cn(
                    'inline-flex min-h-touch shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-semibold leading-none',
                    'transition-colors duration-normal ease-out-expo',
                    active
                      ? 'bg-accent-gradient text-on-accent shadow-lg'
                      : 'bg-surface-sunken text-muted hover:text-ink',
                  )}
                >
                  {chip.label}
                  <span
                    className={cn(
                      'inline-flex h-4 min-w-4 items-center justify-center rounded-pill px-1 text-xs tabular-nums',
                      active ? 'bg-white/20 text-on-accent' : 'bg-surface-raised text-muted',
                    )}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setSort(sort === 'newest' ? 'oldest' : 'newest')}
                  aria-label={sort === 'newest' ? 'เรียงตามรอนานสุด' : 'เรียงตามล่าสุด'}
                  aria-pressed={sort === 'oldest'}
                  className={cn(
                    'inline-flex min-h-touch min-w-touch shrink-0 items-center justify-center rounded-md',
                    'transition-colors duration-normal ease-out-expo',
                    sort === 'oldest'
                      ? 'bg-accent-gradient text-on-accent shadow-lg'
                      : 'bg-surface-sunken text-muted hover:text-ink',
                  )}
                >
                  <ArrowDownWideNarrow className="h-4 w-4" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {sort === 'newest' ? 'ล่าสุดก่อน กดเพื่อสลับเป็นรอนานสุด' : 'รอนานสุดก่อน กดเพื่อสลับเป็นล่าสุด'}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2">
          {loading ? (
            <SkeletonRows />
          ) : hasQuery ? (
            <>
              <div className="space-y-1 py-2">{rows}</div>
              <SearchResults results={searchResults} searching={searching} onOpen={onSelect} />
            </>
          ) : visible.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
              <Inbox className="h-10 w-10 text-muted" aria-hidden="true" />
              <p className="text-sm text-muted">ยังไม่มีการสนทนา</p>
            </div>
          ) : (
            <div className="space-y-1 py-2">{rows}</div>
          )}
        </div>

        <div className="flex-none border-t border-border bg-surface-sunken px-3 py-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 text-success">
              <span className="h-1.5 w-1.5 rounded-pill bg-success" aria-hidden="true" />
              กำลังคุย {counts.active}
            </span>
            <span className="inline-flex items-center gap-1.5 text-warning">
              <span className="h-1.5 w-1.5 rounded-pill bg-warning" aria-hidden="true" />
              รอรับ {counts.waiting}
            </span>
            <span className="inline-flex items-center gap-1.5 text-muted">
              <span className="h-1.5 w-1.5 rounded-pill bg-muted" aria-hidden="true" />
              ทั้งหมด {counts.all}
            </span>
          </div>
        </div>
      </div>
      )}
    </aside>
    </TooltipProvider>
  );
}
