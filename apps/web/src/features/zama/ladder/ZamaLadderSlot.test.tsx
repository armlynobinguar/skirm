// With NEXT_PUBLIC_ZAMA_ENABLED off, Leaderboards gets no "My rank" card and loads no chain code.
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/zama/config', () => ({ zamaConfig: { enabled: false, contracts: { ladder: '0x00000000000000000000000000000000000000a8' } } }));
vi.mock('./MyRank', () => {
  throw new Error('MyRank must not load with the Zama flag off');
});

import { ZamaLadderSlot } from './ZamaLadderSlot';

describe('ZamaLadderSlot', () => {
  it('renders nothing with the Zama flag off', () => {
    const { container } = render(<ZamaLadderSlot />);
    expect(container).toBeEmptyDOMElement();
  });
});
