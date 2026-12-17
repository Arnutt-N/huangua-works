'use client';

import { useCallback, useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { fetchCannedResponses, fetchStaff, markConversationRead } from './_lib/api';
import type { CannedResponse, Message, SseChatEvent, StaffMember } from './_lib/types';
import { useChatSse } from './_hooks/use-chat-sse';
import { useConversations } from './_hooks/use-conversations';
import { useMessages } from './_hooks/use-messages';
import { useMessageSearch } from './_hooks/use-message-search';
import { CannedManageDialog } from './_components/canned-manage-dialog';
import { ChatArea } from './_components/chat-area';
import { ConversationList } from './_components/conversation-list';
import { AdminErrorState } from '@/components/admin/admin-error-state';
import { CustomerPanel } from './_components/customer-panel';
import { TransferDialog } from './_components/transfer-dialog';

export function ChatClient({ adminUserId }: { adminUserId: string }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [listOpen, setListOpen] = useState(true);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [cannedManageOpen, setCannedManageOpen] = useState(false);
  const [cannedResponses, setCannedResponses] = useState<CannedResponse[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [slaBreachedIds, setSlaBreachedIds] = useState<ReadonlySet<string>>(new Set());

  const {
    conversations,
    trimmed,
    visible,
    counts,
    loading,
    feedback,
    error,
    errorCode,
    filter,
    setFilter,
    sort,
    setSort,
    query,
    setQuery,
    loadConversations,
    togglePref,
    markReadLocal,
  } = useConversations();

  const {
    messages,
    closeRoom,
    loadState,
    detail,
    setDetail,
    selectedMode,
    setSelectedMode,
    actionError,
    hasMore,
    loadMessages,
    loadOlder,
    applyIncoming,
    send,
    retry,
    changeMode,
    transfer,
  } = useMessages(loadConversations);

  const { results: searchResults, searching } = useMessageSearch(query);

  const loadSlaBreaches = useCallback(() => {
    // § เตือนเฉพาะในหน้าแชท ไม่ยิง notification (ตัดสินใน Review Gate ของ PRP line-gap-closure)
    void fetch('/api/line/admin/sla-breaches')
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { breaches?: { conversationId: string }[] } | null) => {
        if (body?.breaches) setSlaBreachedIds(new Set(body.breaches.map((b) => b.conversationId)));
      })
      .catch(() => {});
  }, []);

  const loadCanned = useCallback(() => {
    void fetchCannedResponses().then((rows) => setCannedResponses(rows ?? []));
  }, []);

  useEffect(() => {
    loadCanned();
    void fetchStaff().then(setStaff);
    loadSlaBreaches();
  }, [loadCanned, loadSlaBreaches]);

  const { connected } = useChatSse({
    onOpen: () => {
      loadConversations();
      if (selectedId) {
        void loadMessages(selectedId).then((loaded) => {
          if (!loaded) return;
          markConversationRead(selectedId);
          markReadLocal(selectedId);
        });
      }
    },
    onEvent: (event: SseChatEvent) => {
      if (event.type === 'new_message') {
        if (event.conversationId === selectedId) {
          // SAFETY: SSE new_message payload มาจาก server เดียวกับที่เสิร์ฟ list — shape ตรง Message
          // ถ้า drift จะพังที่ render ของข้อความนั้น ไม่ใช่ทั้งหน้า (applyIncoming ไม่ throw)
          const applied = applyIncoming(event.conversationId, event.payload as unknown as Message);
          if (applied && loadState === 'ready' && detail?.id === selectedId) {
            markConversationRead(selectedId);
          }
        }
        loadConversations();
      }
      if (event.type === 'mode_change' || event.type === 'conversation_update') {
        loadConversations();
        loadSlaBreaches();
        if (event.conversationId === selectedId) {
          if (event.payload?.mode) setSelectedMode(event.payload.mode);
          // อัปเดตเจ้าของห้องทันที (โอนแชท/รับเรื่องจากเครื่องอื่น) — banner สลับถูกต้อง
          setDetail((prev) =>
            prev && prev.id === event.conversationId
              ? {
                  ...prev,
                  mode: event.payload?.mode ?? prev.mode,
                  assignedAdminId: event.payload?.assignedAdminId ?? prev.assignedAdminId,
                }
              : prev,
          );
        }
      }
    },
  });

  const handleSelect = useCallback(
    (id: string) => {
      setSelectedId(id);
      void loadMessages(id, true).then((loaded) => {
        if (!loaded) return;
        markConversationRead(id);
        markReadLocal(id);
      });
    },
    [loadMessages, markReadLocal],
  );

  const selectedConv = conversations.find((c) => c.id === selectedId) ?? null;
  const customerName = selectedConv?.displayName ?? null;

  // human_active แต่คนถือห้องเป็นแอดมินคนอื่น → โชว์ banner + ปิดช่องพิมพ์
  const ownedByOther =
    selectedMode === 'human_active' &&
    !!detail?.assignedAdminId &&
    detail.assignedAdminId !== adminUserId;
  const ownershipBanner = ownedByOther
    ? {
        ownerName:
          selectedConv?.assignedAdminName ??
          staff.find((s) => s.id === detail?.assignedAdminId)?.fullName ??
          null,
      }
    : null;

  const handleTakeover = useCallback(() => {
    if (selectedId) void transfer(selectedId, adminUserId);
  }, [selectedId, transfer, adminUserId]);

  const showPanel = panelOpen && !!selectedId;
  const retryLoad = () => {
    if (selectedId) handleSelect(selectedId);
  };
  const loadFeedback = loadState === 'error' ? (
    <div className="p-4" role="alert">
      <p>โหลดบทสนทนาไม่สำเร็จ</p>
      <button type="button" className="underline" onClick={retryLoad}>ลองอีกครั้ง</button>
    </div>
  ) : loadState === 'loading' ? (
    <p className="p-4" role="status">กำลังโหลดบทสนทนา</p>
  ) : null;

  return (
    <>
      <div className="flex h-[calc(100dvh-4rem)] w-full overflow-hidden bg-surface font-sans">
        {/* มือถือ: แสดงรายการเต็มจอ แล้วสลับไปหน้าต่างแชทเมื่อเลือกห้อง */}
        {error && !conversations.length ? (
          <AdminErrorState error={error} errorCode={errorCode} onRetry={() => void loadConversations()} variant="inline" />
        ) : (
          feedback?.type === 'error' && (
            <p role="status" className="px-3 py-2 text-sm text-danger">{feedback.msg}</p>
          )
        )}
        <ConversationList
          trimmed={trimmed}
          collapsed={!listOpen}
          onToggleCollapsed={() => setListOpen((v) => !v)}
          visible={visible}
          counts={counts}
          loading={loading}
          filter={filter}
          setFilter={setFilter}
          sort={sort}
          setSort={setSort}
          query={query}
          setQuery={setQuery}
          searchResults={searchResults}
          searching={searching}
          selectedId={selectedId}
          slaBreachedIds={slaBreachedIds}
          onSelect={handleSelect}
          onTogglePin={(id, pinned) => togglePref(id, { pinned })}
          onToggleMute={(id, muted) => togglePref(id, { muted })}
          onMarkRead={(id) => {
            markConversationRead(id);
            markReadLocal(id);
          }}
        />
        <ChatArea
          loadFeedback={loadFeedback}
          connected={connected}
          counts={counts}
          listCollapsed={!listOpen}
          onToggleList={() => setListOpen((v) => !v)}
          onQuickFilter={setFilter}
          selectedId={selectedId}
          customerName={customerName}
          customerPicture={selectedConv?.pictureUrl ?? null}
          mode={selectedMode}
          messages={messages}
          hasMore={hasMore}
          actionError={actionError}
          ownershipBanner={ownershipBanner}
          cannedResponses={cannedResponses}
          panelOpen={panelOpen}
          onBack={() => {
            closeRoom();
            setSelectedId(null);
          }}
          onModeChange={(mode) => selectedId && changeMode(selectedId, mode)}
          onSend={(text) => selectedId && send(selectedId, text)}
          onRetry={(msg) => selectedId && retry(selectedId, msg)}
          onLoadOlder={() => selectedId && loadOlder(selectedId)}
          onTakeover={handleTakeover}
          onTransfer={() => setTransferOpen(true)}
          onManageCanned={() => setCannedManageOpen(true)}
          onTogglePanel={() => setPanelOpen((v) => !v)}
          onOpenPanelMobile={() => setMobilePanelOpen(true)}
        />
        {/* คอลัมน์ขวา: ข้อมูลลูกค้า (desktop เท่านั้น — mobile ใช้ dialog) */}
        {showPanel && (
          <aside className="hidden w-72 flex-none border-l border-border bg-surface-raised md:block">
            {loadFeedback ?? <CustomerPanel
              conversation={selectedConv}
              detail={detail}
              staff={staff}
              messages={messages}
              onTagsSaved={loadConversations}
              onClose={() => setPanelOpen(false)}
            />}
          </aside>
        )}
      </div>

      {/* mobile: ข้อมูลลูกค้าเป็น dialog */}
      <Dialog open={mobilePanelOpen} onOpenChange={setMobilePanelOpen}>
        <DialogContent className="p-0">
          <DialogTitle className="sr-only">ข้อมูลลูกค้า</DialogTitle>
          {loadFeedback ?? <CustomerPanel
            conversation={selectedConv}
            detail={detail}
            staff={staff}
            messages={messages}
            onTagsSaved={loadConversations}
          />}
        </DialogContent>
      </Dialog>

      <TransferDialog
        open={transferOpen}
        onOpenChange={setTransferOpen}
        staff={staff}
        currentOwnerId={detail?.assignedAdminId ?? null}
        onConfirm={async (toAdminId, reason) => {
          if (!selectedId) return false;
          return transfer(selectedId, toAdminId, reason);
        }}
      />

      <CannedManageDialog
        open={cannedManageOpen}
        onOpenChange={setCannedManageOpen}
        items={cannedResponses}
        onChanged={loadCanned}
      />
    </>
  );
}
