import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AboutCard } from './Help';

describe('About HyperDrive (Batch 18)', () => {
  it('shows the WinFsp notice and repository link that WinFsp’s FLOSS exception requires', () => {
    render(<AboutCard />);
    expect(screen.getByRole('heading', { name: 'About HyperDrive' })).toBeInTheDocument();
    expect(screen.getByText('WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos')).toBeInTheDocument();
    expect(screen.getByText(/github\.com\/winfsp\/winfsp/)).toBeInTheDocument();
    expect(screen.getByText(/GNU General Public License version 3/)).toBeInTheDocument();
  });
});
