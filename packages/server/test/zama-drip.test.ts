// "Get started on Sepolia" drip: gating on ZAMA_ENABLED and a key, the env limits, and the low fees
// (never ethers' 1 gwei default tip).
import { describe, expect, it } from 'vitest';
import { OperatorQueue } from '../src/zama/operator-queue';
import {
  DEFAULT_DRIP_DAILY_CAP,
  DEFAULT_DRIP_WEI,
  DRIP_TIP_WEI,
  TRANSFER_GAS,
  WalletDripSender,
  createDrip,
  dripConfig,
  dripFees,
  type DripWallet,
} from '../src/zama/drip';

const KEY = '0x' + '11'.repeat(32);
const OP_KEY = '22'.repeat(32);
const quiet = () => {
  const warnings: string[] = [];
  return { warnings, log: { warn: (m: string) => void warnings.push(m) } };
};

describe('drip gating', () => {
  it('is off without ZAMA_ENABLED, even with a key', () => {
    expect(createDrip({ ZAMA_DRIP_KEY: KEY }, quiet().log)).toBeNull();
  });

  it('is off with ZAMA_ENABLED but no key', () => {
    const q = quiet();
    expect(createDrip({ ZAMA_ENABLED: '1' }, q.log)).toBeNull();
    expect(q.warnings).toEqual([]);
  });

  it('refuses a malformed key without logging it', () => {
    const q = quiet();
    expect(createDrip({ ZAMA_ENABLED: '1', ZAMA_DRIP_KEY: 'not-a-key-secret' }, q.log)).toBeNull();
    expect(q.warnings.join('\n')).toMatch(/ZAMA_DRIP_KEY is not a 32-byte hex key/);
    expect(q.warnings.join('\n')).not.toContain('not-a-key-secret');
  });

  it('sends from ZAMA_DRIP_KEY with the default limits', () => {
    const q = quiet();
    const drip = createDrip({ ZAMA_ENABLED: 'true', ZAMA_DRIP_KEY: KEY, ZAMA_OPERATOR_PRIVATE_KEY: OP_KEY }, q.log);
    expect(drip).not.toBeNull();
    expect(drip!.sender.address).toBe('0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a');
    expect(drip).toMatchObject({ amountWei: DEFAULT_DRIP_WEI, dailyCap: DEFAULT_DRIP_DAILY_CAP });
    expect(q.warnings).toEqual([]);
  });

  it('falls back to the operator key, with a warning', () => {
    const q = quiet();
    const drip = createDrip({ ZAMA_ENABLED: '1', ZAMA_OPERATOR_PRIVATE_KEY: OP_KEY }, q.log);
    expect(drip).not.toBeNull();
    expect(q.warnings.join('\n')).toMatch(/pays from the operator key/);
    expect(q.warnings.join('\n')).not.toContain(OP_KEY);
  });
});

describe('drip config', () => {
  it('defaults to 0.0005 ETH and 50 a day', () => {
    expect(DEFAULT_DRIP_WEI).toBe(500_000_000_000_000n);
    expect(dripConfig({}, quiet().log)).toEqual({ amountWei: 500_000_000_000_000n, dailyCap: 50 });
  });

  it('reads ZAMA_DRIP_WEI and ZAMA_DRIP_DAILY_CAP, ignoring bad values', () => {
    expect(dripConfig({ ZAMA_DRIP_WEI: '1000000000000000', ZAMA_DRIP_DAILY_CAP: '7' }, quiet().log)).toEqual({
      amountWei: 1_000_000_000_000_000n,
      dailyCap: 7,
    });
    const q = quiet();
    expect(dripConfig({ ZAMA_DRIP_WEI: '0.01', ZAMA_DRIP_DAILY_CAP: '-1' }, q.log)).toEqual({ amountWei: DEFAULT_DRIP_WEI, dailyCap: 50 });
    expect(q.warnings).toHaveLength(2);
  });
});

describe('drip fees', () => {
  it('tips 0.002 gwei and caps at twice the base fee plus the tip', () => {
    expect(DRIP_TIP_WEI).toBe(2_000_000n);
    expect(dripFees(1_000n)).toEqual({ maxPriorityFeePerGas: 2_000_000n, maxFeePerGas: 2_002_000n });
    expect(dripFees(3_000_000_000n)).toEqual({ maxPriorityFeePerGas: 2_000_000n, maxFeePerGas: 6_002_000_000n });
  });

  it('sends a type-2 transfer with those fees, never a 1 gwei tip', async () => {
    const sent: unknown[] = [];
    const wallet: DripWallet = {
      address: '0xAbCdEf0000000000000000000000000000000001',
      getBalance: async () => 7n,
      latestBaseFee: async () => 9n,
      sendTransaction: async (tx) => {
        sent.push(tx);
        return { hash: '0xfeed' };
      },
    };
    const sender = new WalletDripSender(wallet, new OperatorQueue());
    expect(sender.address).toBe('0xabcdef0000000000000000000000000000000001');
    expect(await sender.balanceOf('0x1')).toBe(7n);
    expect(await sender.send('0x00000000000000000000000000000000000000b0', 500n)).toEqual({ txHash: '0xfeed' });
    expect(sent).toEqual([
      {
        to: '0x00000000000000000000000000000000000000b0',
        value: 500n,
        gasLimit: TRANSFER_GAS,
        type: 2,
        maxPriorityFeePerGas: 2_000_000n,
        maxFeePerGas: 2_000_018n,
      },
    ]);
    const tip = (sent[0] as { maxPriorityFeePerGas: bigint }).maxPriorityFeePerGas;
    expect(tip < 1_000_000_000n).toBe(true);
  });

  it('refuses to send without a base fee (it would fall back to the default fees)', async () => {
    const sender = new WalletDripSender(
      { address: '0x0000000000000000000000000000000000000001', getBalance: async () => 0n, latestBaseFee: async () => null, sendTransaction: async () => ({ hash: '0x' }) },
      new OperatorQueue(),
    );
    await expect(sender.send('0x0000000000000000000000000000000000000002', 1n)).rejects.toThrow(/base fee/);
  });
});
