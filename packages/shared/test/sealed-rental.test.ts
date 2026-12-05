import { describe, expect, it } from 'vitest';
import { agentRefPreimage, rentalPassStatus, rentalSettlement } from '../src/sealed-rental';

describe('sealed rentals', () => {
  it('names the agent reference preimage and refuses an empty id', () => {
    expect(agentRefPreimage('agt_1')).toBe('skirm-agent:agt_1');
    expect(() => agentRefPreimage('')).toThrow();
  });

  it('reads pass statuses by index', () => {
    expect(rentalPassStatus(0)).toBe('none');
    expect(rentalPassStatus(2n)).toBe('granted');
    expect(rentalPassStatus(3)).toBe('refused');
    expect(rentalPassStatus(9)).toBe('none');
  });

  it('pays the owner and refunds the change when the payment covers the price', () => {
    expect(rentalSettlement(10n, 10n, 0)).toEqual({ ok: true, owner: 10n, fee: 0n, refund: 0n });
    expect(rentalSettlement(10n, 15n, 0)).toEqual({ ok: true, owner: 10n, fee: 0n, refund: 5n });
    expect(rentalSettlement(1000n, 1000n, 250)).toEqual({ ok: true, owner: 975n, fee: 25n, refund: 0n });
    expect(rentalSettlement(1000n, 1000n, 250, false)).toEqual({ ok: true, owner: 1000n, fee: 0n, refund: 0n });
  });

  it('refunds everything and pays nobody when short', () => {
    expect(rentalSettlement(10n, 9n, 250)).toEqual({ ok: false, owner: 0n, fee: 0n, refund: 9n });
    expect(rentalSettlement(10n, 0n, 0)).toEqual({ ok: false, owner: 0n, fee: 0n, refund: 0n });
  });
});
