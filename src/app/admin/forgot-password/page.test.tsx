// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import ForgotPasswordPage from './page';

vi.mock('@/components/landing/Navbar', () => ({ Navbar: () => null }));
vi.mock('@/components/site/site-footer', () => ({ SiteFooter: () => null }));

it('แจ้งให้ติดต่อผู้ดูแลระบบสูงสุดโดยไม่ขออีเมล', () => {
  const { container } = render(<ForgotPasswordPage />);
  expect(screen.getByText(/ผู้ดูแลระบบสูงสุด/)).toBeTruthy();
  expect(container.querySelector('form')).toBeNull();
  expect(screen.getByRole('link', { name: 'กลับหน้าเข้าระบบ' }).getAttribute('href')).toBe('/admin/login');
});
