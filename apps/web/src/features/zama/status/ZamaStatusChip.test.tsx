import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ZamaServiceRow, ZamaStatusSnapshot } from '@/lib/zama/status';
import type { ZamaStatusStore } from './useZamaStatus';
import { ZamaStatusChip } from './ZamaStatusChip';

vi.mock('@/lib/zama/config', () => ({ zamaConfig: { enabled: true, rpcUrl: '' } }));

const NOW = Date.parse('2026-12-01T12:00:00Z');
const ok = (id: ZamaServiceRow['id'], label: string, latencyMs: number | null = 120): ZamaServiceRow => ({
  id,
  label,
  status: 'ok',
  latencyMs,
  detail: '',
  affects: '',
});

const store = (snap: ZamaStatusSnapshot | null): ZamaStatusStore => ({
  get: () => snap,
  subscribe: () => () => {},
  refresh: async () => {},
});

const healthy: ZamaStatusSnapshot = {
  status: 'ok',
  checkedAt: NOW - 20_000,
  services: [ok('rpc', 'Sepolia RPC', 180), ok('relayer', 'Zama relayer', 420), ok('kms', 'Zama KMS', null)],
};
const slow: ZamaStatusSnapshot = {
  ...healthy,
  status: 'slow',
  services: [
    healthy.services[0]!,
    { id: 'relayer', label: 'Zama relayer', status: 'slow', latencyMs: 3100, detail: 'Answering slowly', affects: 'Encrypting bids and stakes may be slow' },
    healthy.services[2]!,
  ],
};
const down: ZamaStatusSnapshot = {
  ...healthy,
  status: 'down',
  services: [{ id: 'rpc', label: 'Sepolia RPC', status: 'down', latencyMs: null, detail: 'No answer', affects: 'Balances, matches and transactions cannot load' }],
};

describe('ZamaStatusChip', () => {
  it.each([
    [healthy, 'OK', 'ok'],
    [slow, 'Slow', 'slow'],
    [down, 'Down', 'down'],
    [null, 'Checking', 'unknown'],
  ] as const)('shows the %#th state as text, not colour alone', (snap, word, status) => {
    render(<ZamaStatusChip store={store(snap)} now={() => NOW} />);
    const chip = screen.getByRole('button', { name: `Zama network: ${word}` });
    expect(chip).toHaveTextContent(`Zama${word}`);
    expect(chip).toHaveAttribute('data-status', status);
  });

  it('opens a labelled dialog listing each service, its status, latency and what it affects', async () => {
    const user = userEvent.setup();
    render(<ZamaStatusChip store={store(slow)} now={() => NOW} />);
    const chip = screen.getByRole('button', { name: 'Zama network: Slow' });
    expect(chip).toHaveAttribute('aria-haspopup', 'dialog');
    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(chip);
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    const dialog = screen.getByRole('dialog', { name: 'Zama network' });
    expect(chip).toHaveAttribute('aria-controls', dialog.id);
    const items = within(dialog).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Sepolia RPCOK180 ms');
    expect(items[1]).toHaveTextContent('Zama relayerSlow3100 ms');
    expect(items[1]).toHaveTextContent('Answering slowly. Encrypting bids and stakes may be slow.');
    expect(items[2]).toHaveTextContent('Zama KMSOK');
    expect(dialog).toHaveTextContent('Checked 20s ago');
  });

  it('closes on Escape and gives focus back to the chip, and on a press outside', async () => {
    const user = userEvent.setup();
    render(
      <>
        <ZamaStatusChip store={store(healthy)} now={() => NOW} />
        <p>outside</p>
      </>,
    );
    const chip = screen.getByRole('button', { name: 'Zama network: OK' });
    await user.click(chip);
    expect(screen.getByRole('dialog')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(chip).toHaveFocus();
    expect(chip).toHaveAttribute('aria-expanded', 'false');

    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeVisible();
    await user.click(screen.getByText('outside'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says it is still checking before the first answer', async () => {
    const user = userEvent.setup();
    render(<ZamaStatusChip store={store(null)} />);
    await user.click(screen.getByRole('button', { name: 'Zama network: Checking' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Checking the network…');
  });
});
