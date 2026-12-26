// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import OfflinePage from './page';

describe('OfflinePage — ข้อความต้องตรงกับพฤติกรรมจริง (#303)', () => {
  it('ไม่อ้างว่าส่งข้อมูลอัตโนมัติเมื่อเน็ตกลับมา และบอกให้เจ้าหน้าที่ส่งเองเมื่อกลับเข้าสู่ระบบ', () => {
    render(<OfflinePage />);
    const body = document.body.textContent ?? '';
    expect(body).not.toContain('ส่งข้อมูลอัตโนมัติ');
    expect(body).toMatch(/ยังไม่ได้ส่ง|ยังไม่ได้ส่งขึ้นระบบ/);
    expect(body).toContain('ส่งเอง');
  });

  it('มีลิงก์กลับหน้าจัดการเรื่อง (/admin) และคิวนัดหมาย (/admin/queue) เมื่อเน็ตกลับมา', () => {
    render(<OfflinePage />);
    const hrefs = screen.getAllByRole('link').map(a => a.getAttribute('href'));
    expect(hrefs).toContain('/admin');
    expect(hrefs).toContain('/admin/queue');
  });
});
