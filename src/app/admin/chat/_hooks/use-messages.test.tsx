// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useMessages } from './use-messages';

function room(id: string) {
  return Response.json({ conversation: { id, mode: 'bot_active' }, messages: [], hasMore: false });
}

afterEach(() => vi.unstubAllGlobals());

it('ใช้ผลโหลดล่าสุดเมื่อเชื่อมต่อใหม่ระหว่างเปิดห้อง', async () => {
  let finish!: (response: Response) => void;
  const initial = new Promise<Response>((resolve) => { finish = resolve; });
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(initial).mockResolvedValueOnce(room('a')));
  const { result } = renderHook(() => useMessages(() => {}));
  let pending!: Promise<boolean>;
  act(() => { pending = result.current.loadMessages('a', true); });
  await act(async () => {
    expect(await result.current.loadMessages('a')).toBe(true);
    finish(new Response(null, { status: 500 }));
    expect(await pending).toBe(false);
  });
  expect(result.current.loadState).toBe('ready');
  expect(result.current.detail?.id).toBe('a');
});

it('เก็บข้อความ SSE ที่มาถึงระหว่างโหลดประวัติหลังเชื่อมต่อใหม่', async () => {
  let finish!: (response: Response) => void;
  const refresh = new Promise<Response>((resolve) => { finish = resolve; });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(room('a')).mockReturnValueOnce(refresh));
  const { result } = renderHook(() => useMessages(() => {}));
  await act(async () => { await result.current.loadMessages('a', true); });
  let pending!: Promise<boolean>;
  act(() => { pending = result.current.loadMessages('a'); });
  act(() => {
    const incoming = {
      id: 'live',
      sender: 'user' as const,
      messageType: 'text' as const,
      textContent: 'ข้อความล่าสุด',
      createdAt: '2026-12-17T00:00:00Z',
    };
    expect(result.current.applyIncoming('other-room', incoming)).toBe(false);
    expect(result.current.applyIncoming('a', incoming)).toBe(true);
  });
  await act(async () => {
    finish(room('a'));
    expect(await pending).toBe(true);
  });
  expect(result.current.messages.map(({ id }) => id)).toEqual(['live']);
});

it('ไม่นับว่าโหลดสำเร็จเมื่อออกจากห้องก่อนคำขอตอบกลับ', async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise<Response>((resolve) => {
    finish = resolve;
  })));
  const { result } = renderHook(() => useMessages(() => {}));
  let pending!: Promise<boolean>;
  act(() => { pending = result.current.loadMessages('a', true); });
  act(() => result.current.closeRoom());
  await act(async () => {
    finish(room('a'));
    expect(await pending).toBe(false);
    expect(await result.current.loadMessages('a')).toBe(false);
  });
  expect(result.current.detail).toBeNull();
});

it('แสดงข้อผิดพลาดเมื่อโหลดไม่สำเร็จ และโหลดห้องเดิมซ้ำได้', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(room('a')));
  const { result } = renderHook(() => useMessages(() => {}));
  await act(async () => { expect(await result.current.loadMessages('a', true)).toBe(false); });
  expect(result.current.loadState).toBe('error');
  await act(async () => { expect(await result.current.loadMessages('a', true)).toBe(true); });
  expect(result.current.loadState).toBe('ready');
  expect(result.current.detail?.id).toBe('a');
});

it('ไม่ใช้ผลจากห้องเก่าที่ตอบกลับหลังสลับห้อง', async () => {
  let finishOld!: (response: Response) => void;
  const old = new Promise<Response>((resolve) => { finishOld = resolve; });
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce(room('b')));
  const { result } = renderHook(() => useMessages(() => {}));
  let first!: Promise<boolean>;
  act(() => { first = result.current.loadMessages('a', true); });
  await act(async () => { await result.current.loadMessages('b', true); });
  await act(async () => {
    finishOld(room('a'));
    expect(await first).toBe(false);
  });
  expect(result.current.detail?.id).toBe('b');
});
