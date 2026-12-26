import { describe, expect, it, vi } from 'vitest';
import { LineApiError } from './client';

// § getHeaders ระเบิดเมื่อ token หาย — เทสอื่นตั้ง token ปลอมไว้ ส่วนเคส token หายลบเองในเทสนั้น
process.env.LINE_CHANNEL_ACCESS_TOKEN ??= 'test-token-for-unit-tests';

const { circuitMock } = vi.hoisted(() => ({
  circuitMock: vi.fn(async (_endpoint: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock('./circuit-breaker', () => ({
  withLineCircuit: circuitMock,
  LineCircuitOpenError: class LineCircuitOpenError extends Error {},
}));

function lineResponse(status: number, init?: { headers?: Record<string, string> }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(init?.headers ?? {}),
    text: async () => '',
  } as Response;
}

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;
function mockFetch(responder: () => Response): FetchMock {
  const fn = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => responder()) as unknown as FetchMock;
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('LINE client · retry key และ timeout เฉพาะ broadcast/multicast', () => {
  it('broadcast ส่ง header X-Line-Retry-Key รูป UUID และ signal ไม่ถูก abort', async () => {
    const fetchMock = mockFetch(() => lineResponse(200));
    const { broadcastMessage } = await import('./client');

    const ack = await broadcastMessage([{ type: 'text', text: 'สวัสดี' }], '11111111-1111-5111-8111-111111111111');

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Line-Retry-Key']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect((init.signal as AbortSignal).aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ack).toEqual({ replayed: false });
  });

  it('multicast ส่ง retry key เดิมทุกครั้งที่เรียก retry', async () => {
    const fetchMock = mockFetch(() => lineResponse(200));
    const { multicast } = await import('./client');
    const key = '22222222-2222-5222-8222-222222222222';

    await multicast(['U1'], [{ type: 'text', text: 'สวัสดี' }], key);
    await multicast(['U1'], [{ type: 'text', text: 'สวัสดี' }], key);

    const headers = fetchMock.mock.calls.map((call) => (call[1] as RequestInit).headers as Record<string, string>);
    expect(headers[0]?.['X-Line-Retry-Key']).toBe(key);
    expect(headers[1]?.['X-Line-Retry-Key']).toBe(key);
  });

  it('post endpoint อื่นไม่มี retry key แต่มี timeout ของ reply (F-003)', async () => {
    const fetchMock = mockFetch(() => lineResponse(200));
    const { replyMessage } = await import('./client');

    await replyMessage('reply-1', [{ type: 'text', text: 'สวัสดี' }]);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)['X-Line-Retry-Key']).toBeUndefined();
    // § F-003: reply/push ต้องมีเพดานเวลา — ไม่ปล่อย HTTP ค้างครอง drain budget
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('pushMessage ไม่ใส่ retry key ถ้าไม่ส่ง และใส่ X-Line-Retry-Key เมื่อระบุ retryKey (#304)', async () => {
    const fetchMock = mockFetch(() => lineResponse(200));
    const { pushMessage } = await import('./client');
    const key = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    await pushMessage('U1', [{ type: 'text', text: 'สถานะ' }]);
    await pushMessage('U1', [{ type: 'text', text: 'สถานะ' }], 10000, key);

    const h0 = (fetchMock.mock.calls[0]?.[1] as RequestInit).headers as Record<string, string>;
    const h1 = (fetchMock.mock.calls[1]?.[1] as RequestInit).headers as Record<string, string>;
    expect(h0['X-Line-Retry-Key']).toBeUndefined();
    expect(h1['X-Line-Retry-Key']).toBe(key);
  });

  it('replyMessage รับ timeoutMs กำหนดเองได้', async () => {
    const fetchMock = mockFetch(() => lineResponse(200));
    const { replyMessage } = await import('./client');

    await replyMessage('reply-1', [{ type: 'text', text: 'สวัสดี' }], 2500);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('409 พร้อม accepted request id ถือเป็นสำเร็จและระบุว่าเป็นคำขอซ้ำ', async () => {
    mockFetch(() =>
      lineResponse(409, { headers: { 'x-line-accepted-request-id': 'req-123' } }),
    );
    const { broadcastMessage } = await import('./client');

    await expect(
      broadcastMessage([{ type: 'text', text: 'สวัสดี' }], '33333333-3333-5333-8333-333333333333'),
    ).resolves.toEqual({ replayed: true });
  });

  it('409 ไม่มี accepted request id → โยน LineApiError status 409', async () => {
    const fetchMock = mockFetch(() => lineResponse(409));
    const { broadcastMessage } = await import('./client');

    await expect(
      broadcastMessage([{ type: 'text', text: 'สวัสดี' }], '44444444-4444-5444-8444-444444444444'),
    ).rejects.toMatchObject({ name: 'LineApiError', status: 409 } satisfies Partial<LineApiError>);
  });
});

describe('LineApiError · Retry-After เฉพาะ 429', () => {
  async function failure(status: number, headers?: Record<string, string>): Promise<unknown> {
    mockFetch(() => lineResponse(status, { headers }));
    const { broadcastMessage } = await import('./client');
    return broadcastMessage([{ type: 'text', text: 'สวัสดี' }], '55555555-5555-5555-8555-555555555555')
      .then(() => null)
      .catch((error: unknown) => error);
  }

  it('429 พร้อม Retry-After 42 วิ → retryAfterMs 42000', async () => {
    await expect(failure(429, { 'Retry-After': '42' })).resolves.toMatchObject({
      name: 'LineApiError',
      status: 429,
      retryAfterMs: 42000,
    } satisfies Partial<LineApiError>);
  });

  it('429 พร้อม Retry-After 99999 วิ → clamp ที่ 60000 ms', async () => {
    await expect(failure(429, { 'Retry-After': '99999' })).resolves.toMatchObject({
      name: 'LineApiError',
      status: 429,
      retryAfterMs: 60000,
    } satisfies Partial<LineApiError>);
  });

  it('429 ไม่มี Retry-After → retryAfterMs ไม่กำหนด', async () => {
    const error = await failure(429);
    expect(error).toBeInstanceOf(LineApiError);
    expect((error as LineApiError).retryAfterMs).toBeUndefined();
  });

  it('500 พร้อม Retry-After → ไม่แปลงเป็น retryAfterMs', async () => {
    const error = await failure(500, { 'Retry-After': '42' });
    expect(error).toBeInstanceOf(LineApiError);
    expect((error as LineApiError).retryAfterMs).toBeUndefined();
  });
});

describe('LINE client · circuit/timeout/encode ของ richmenu และ profile', () => {
  it('createLineRichMenu ผ่าน circuit key /richmenu/create และคืน richMenuId', async () => {
    circuitMock.mockClear();
    mockFetch(() => ({ ...lineResponse(200), json: async () => ({ richMenuId: 'rich-1' }) }) as Response);
    const { createLineRichMenu } = await import('./client');
    await expect(createLineRichMenu({})).resolves.toBe('rich-1');
    expect(circuitMock).toHaveBeenCalledWith('/richmenu/create', expect.any(Function));
  });

  it('circuit เปิดอยู่ → getProfile คืน null โดยไม่ยิง fetch', async () => {
    const { LineCircuitOpenError } = await import('./circuit-breaker');
    circuitMock.mockRejectedValueOnce(new LineCircuitOpenError('/profile/get'));
    const fetchMock = mockFetch(() => lineResponse(500));
    const { getProfile } = await import('./client');
    await expect(getProfile('U123')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('getProfile encode userId ใน URL', async () => {
    const fetchMock = mockFetch(() => ({ ...lineResponse(200), json: async () => ({ displayName: 'x' }) }) as Response);
    const { getProfile } = await import('./client');
    await getProfile('U a/b');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/profile/U%20a%2Fb');
  });

  it('getLineRichMenu encode richMenuId ใน URL', async () => {
    const fetchMock = mockFetch(() => lineResponse(404));
    const { getLineRichMenu } = await import('./client');
    await expect(getLineRichMenu('id x')).resolves.toBeNull();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/richmenu/id%20x');
  });

  it('uploadLineRichMenuImage ส่ง AbortSignal ให้ fetch — abort แล้ว promise reject (timeout กันค้าง)', async () => {
    // § fake timer ไม่ขับ AbortSignal.timeout ของ Node — แทนที่ด้วย controller ที่คุมเองเพื่อพิสูจน์สาย signal
    const controller = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    try {
      const fetchMock = vi.fn((_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const { uploadLineRichMenuImage } = await import('./client');
      const pending = uploadLineRichMenuImage('rich-1', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const assertion = expect(pending).rejects.toThrow();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
      controller.abort();
      await assertion;
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('token ไม่ตั้งค่า → throw ชัดเจนก่อนยิง fetch ไม่ใช่ Bearer undefined', async () => {
    const saved = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
    try {
      const fetchMock = mockFetch(() => lineResponse(200));
      const { broadcastMessage } = await import('./client');
      await expect(broadcastMessage([{ type: 'text', text: 'x' }], 'key-1')).rejects.toThrow('LINE_CHANNEL_ACCESS_TOKEN');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      if (saved !== undefined) process.env.LINE_CHANNEL_ACCESS_TOKEN = saved;
    }
  });
});
