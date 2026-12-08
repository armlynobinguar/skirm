import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ZamaStatusSlot } from './ZamaStatusSlot';

vi.mock('@/lib/zama/config', () => ({ zamaConfig: { enabled: false, rpcUrl: '' } }));

describe('ZamaStatusSlot', () => {
  it('renders nothing, and checks nothing, with Zama off', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const { container } = render(<ZamaStatusSlot />);
    expect(container).toBeEmptyDOMElement();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});
