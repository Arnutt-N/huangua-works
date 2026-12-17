'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchConversationPage, patchConversation, sendReply } from '../_lib/api';
import type { ConversationDetail, Message } from '../_lib/types';

/**
 * state + logic ของห้องแชทที่เปิดอยู่ — optimistic send / retry / dedup / mode change
 * (ย้ายมาจาก chat-client.tsx เดิมแบบ verbatim — semantics เดิมทุกอย่าง)
 */
export function useMessages(loadConversations: () => void) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [selectedMode, setSelectedMode] = useState<string>('bot_active');
  const [actionError, setActionError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const activeRoom = useRef<string | null>(null);
  const requestVersion = useRef(0);
  const incomingDuringLoad = useRef<Message[] | null>(null);
  const closeRoom = useCallback(() => {
    activeRoom.current = null;
    requestVersion.current++;
    incomingDuringLoad.current = null;
  }, []);
  const loadingOlderRef = useRef(false);
  const messagesRef = useRef<Message[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const loadMessages = useCallback(async (id: string, select = false) => {
    if (select) {
      activeRoom.current = id;
      incomingDuringLoad.current = null;
      setMessages([]);
      setDetail(null);
      setHasMore(false);
      setSelectedMode('bot_active');
      setActionError(null);
    }
    if (activeRoom.current !== id) return false;
    const version = ++requestVersion.current;
    incomingDuringLoad.current ??= [];
    setLoadState('loading');
    const failLoad = () => {
      if (version !== requestVersion.current) return;
      setMessages([]);
      setDetail(null);
      setHasMore(false);
      setSelectedMode('bot_active');
      setLoadState('error');
    };
    try {
      const data = await fetchConversationPage(id);
      if (version !== requestVersion.current) return false;
      if (!data) {
        failLoad();
        return false;
      }
      const ids = new Set(data.messages.map((message) => message.id));
      const incoming = (incomingDuringLoad.current ?? []).filter((message) => {
        if (ids.has(message.id)) return false;
        ids.add(message.id);
        return true;
      });
      setMessages([...data.messages, ...incoming]);
      setDetail(data.conversation);
      setSelectedMode(data.conversation.mode);
      setHasMore(data.hasMore);
      setLoadState('ready');
      return true;
    } catch {
      failLoad();
      return false;
    } finally {
      if (version === requestVersion.current) incomingDuringLoad.current = null;
    }
  }, []);

  // cursor paging ย้อนหลัง — prepend หน้าเก่าโดยไม่แตะข้อความล่าสุด
  const loadOlder = useCallback(async (id: string) => {
    if (loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    const version = requestVersion.current;
    try {
      // cursor = ข้อความจริงที่เก่าสุด (ข้าม optimistic bubble ที่ id ยังเป็น temp-)
      const before = messagesRef.current.find((m) => !m.id.startsWith('temp-'))?.id;
      if (!before) return;
      const data = await fetchConversationPage(id, { before });
      if (data && activeRoom.current === id && version === requestVersion.current) {
        setMessages((prev) => [...data.messages, ...prev]);
        setHasMore(data.hasMore);
      }
    } catch {
      if (version === requestVersion.current) setActionError('โหลดข้อความก่อนหน้าไม่สำเร็จ');
    } finally {
      loadingOlderRef.current = false;
    }
  }, []);

  const applyIncoming = useCallback((conversationId: string, incoming: Message) => {
    if (activeRoom.current !== conversationId) return false;
    incomingDuringLoad.current?.push(incoming);
    setMessages((prev) => {
      // dedup 2 ทาง: id (event ซ้ำ) + clientTempId (แทนที่ optimistic bubble)
      const matches = (m: Message) =>
        m.id === incoming.id ||
        Boolean(incoming.clientTempId && m.clientTempId === incoming.clientTempId);
      if (prev.some(matches)) {
        return prev.map((m) => (matches(m) ? { ...incoming, status: undefined } : m));
      }
      return [...prev, incoming];
    });
    return true;
  }, []);

  const deliverMessage = useCallback(
    async (conversationId: string, text: string, tempId: string) => {
      const markFailed = () =>
        setMessages((prev) =>
          prev.map((m) => (m.clientTempId === tempId ? { ...m, status: 'failed' as const } : m)),
        );
      try {
        const { ok, data } = await sendReply(conversationId, text, tempId);
        if (!ok) {
          markFailed();
          // § 502 push_failed = ข้อความอยู่ใน DB แล้ว (มี messageId) แต่ส่งถึง LINE ไม่สำเร็จ —
          // retry ด้วย tempId เดิมเข้า path retry push ไม่สร้างแถวซ้ำ ต้องบอกให้ชัด
          setActionError(
            data?.pushStatus === 'failed'
              ? 'ส่งถึง LINE ไม่สำเร็จ — ข้อความถูกบันทึกแล้ว แตะเพื่อลองส่งอีกครั้ง'
              : (data?.error ?? 'ส่งข้อความไม่สำเร็จ'),
          );
          return;
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.clientTempId === tempId
              ? { ...m, id: data?.messageId ?? m.id, status: undefined }
              : m,
          ),
        );
        loadConversations();
      } catch {
        markFailed();
        setActionError('ส่งข้อความไม่สำเร็จ — ตรวจสอบการเชื่อมต่อ');
      }
    },
    [loadConversations],
  );

  const send = useCallback(
    (conversationId: string, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      setActionError(null);
      setMessages((prev) => [
        ...prev,
        {
          id: tempId,
          sender: 'admin',
          messageType: 'text',
          textContent: trimmed,
          createdAt: new Date().toISOString(),
          clientTempId: tempId,
          status: 'pending',
        },
      ]);
      void deliverMessage(conversationId, trimmed, tempId);
    },
    [deliverMessage],
  );

  // retry ปลอดภัยเพราะ server dedup ด้วย clientTempId เดิม — ไม่ push ซ้ำหาลูกค้า
  const retry = useCallback(
    (conversationId: string, msg: Message) => {
      if (!msg.clientTempId || !msg.textContent) return;
      setActionError(null);
      setMessages((prev) =>
        prev.map((m) =>
          m.clientTempId === msg.clientTempId ? { ...m, status: 'pending' as const } : m,
        ),
      );
      void deliverMessage(conversationId, msg.textContent, msg.clientTempId);
    },
    [deliverMessage],
  );

  const changeMode = useCallback(
    async (conversationId: string, mode: string) => {
      setActionError(null);
      const result = await patchConversation(conversationId, { mode });
      if (result.ok) {
        setSelectedMode(mode);
      } else {
        setActionError(result.error ?? 'เปลี่ยนโหมดไม่สำเร็จ');
        // sync สถานะจริงจาก server (เช่น แพ้ race รับเรื่อง → เห็นว่าใครถืออยู่)
        loadMessages(conversationId);
      }
      loadConversations();
    },
    [loadConversations, loadMessages],
  );

  // โอนแชท / รับช่วงต่อ — server guard: ต้อง human_active เท่านั้น
  const transfer = useCallback(
    async (conversationId: string, toAdminId: string, reason?: string) => {
      setActionError(null);
      const result = await patchConversation(conversationId, {
        assignedAdminId: toAdminId,
        ...(reason ? { transferReason: reason } : {}),
      });
      if (!result.ok) {
        setActionError(result.error ?? 'โอนแชทไม่สำเร็จ');
      }
      loadMessages(conversationId);
      loadConversations();
      return result.ok;
    },
    [loadConversations, loadMessages],
  );

  return {
    closeRoom,
    loadState,
    messages,
    detail,
    setDetail,
    selectedMode,
    setSelectedMode,
    actionError,
    setActionError,
    hasMore,
    loadMessages,
    loadOlder,
    applyIncoming,
    send,
    retry,
    changeMode,
    transfer,
  };
}
