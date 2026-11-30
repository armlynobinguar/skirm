// Backing is NEAR-only: with NEAR off (the default) /backing is a short notice and the skill panel is empty.
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { BackingScreen } from './BackingScreen';
import { BackWriterPanel } from './BackWriterPanel';

describe('NEAR off', () => {
  it('/backing says backing is not available and links to the Exchange, without asking the api', async () => {
    const { api } = renderWithProviders(<BackingScreen />, { handle: 'ada', api: {} });
    expect(await screen.findByTestId('backing-unavailable')).toHaveTextContent('Backing is not available right now.');
    expect(screen.getByRole('link', { name: 'Go to the Exchange' })).toHaveAttribute('href', '/market');
    expect(document.body.textContent).not.toMatch(/NEAR/);
    expect(api.backingConfig).not.toHaveBeenCalled();
  });

  it('the skill panel renders nothing', () => {
    const { api, container } = renderWithProviders(<BackWriterPanel skillId="skl_1" isCreator={false} />, { handle: 'ada', api: {} });
    expect(container.querySelector('[data-testid="s10-backing"]')).toBeNull();
    expect(api.backingRounds).not.toHaveBeenCalled();
  });
});
