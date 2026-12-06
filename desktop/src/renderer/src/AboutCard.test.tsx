import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AboutCard } from './Help';

describe('About HyperDrive (Batch 18)', () => {
  it('shows the WinFsp notice and repository link that WinFsp’s FLOSS exception requires', () => {
    render(<AboutCard />);
    expect(screen.getByRole('heading', { name: 'About HyperDrive' })).toBeInTheDocument();
    const notice = screen.getByText('WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos');
    // The repository link sits right under the notice, in the same paragraph (plain text comparison).
    const lines = (notice.closest('p')?.textContent ?? '').split('Zissimopoulos');
    expect(lines[1]?.trim()).toBe('github.com/winfsp/winfsp');
    expect(screen.getByText(/GNU General Public License version 3/)).toBeInTheDocument();
  });
});
