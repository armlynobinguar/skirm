import { describe, expect, it } from 'vitest';
import { sealedMatchKey } from '../src/zama/sealed-match';
import {
  ContractSecretMissions,
  createSecretMissionOperator,
  createSecretMissionReader,
  hexOf,
  parseChainMission,
  secretMissionsAddress,
  type MissionRelayer,
  type MissionsContract,
} from '../src/zama/secret-missions';

const ADDR = '0x00000000000000000000000000000000000000Ee';
const OPERATOR = '0x00000000000000000000000000000000000000aa';
const P1 = '0x0000000000000000000000000000000000000001';
const TARGET = '0x' + 'a'.repeat(64);
const COUNT = '0x' + 'b'.repeat(64);
const DAY = 20_423;

const raw = (o: Partial<Awaited<ReturnType<MissionsContract['missionOf']>>> = {}) => ({
  kind: 1n,
  set: true,
  revealRequested: false,
  revealed: false,
  target: 0n,
  completions: 0n,
  submissions: 3n,
  ...o,
});

/** A SecretMissions fake: records every call; each tx is mined before the next is sent. */
function fakeContract(mission = raw()) {
  const calls: unknown[][] = [];
  let pending = 0;
  const tx = (name: string, ...args: unknown[]) => {
    calls.push([name, ...args]);
    const n = ++pending;
    return Promise.resolve({
      hash: `0x${name}`,
      wait: async () => {
        expect(pending).toBe(n);
      },
    });
  };
  const contract: MissionsContract = {
    missionOf: async () => mission,
    revealHandles: async () => [TARGET, COUNT],
    submitted: async () => false,
    setMission: (kind) => tx('setMission', kind),
    submit: (day, key, player, handle, proof) => tx('submit', day, key, player, handle, proof),
    requestReveal: (day) => tx('requestReveal', day),
    finalizeReveal: (day, clear, proof) => tx('finalizeReveal', day, clear, proof),
  };
  return { contract, calls };
}

function fakeRelayer() {
  const inputs: { contract: string; user: string; values: (number | bigint)[] }[] = [];
  const relayer: MissionRelayer = {
    createEncryptedInput(contract, user) {
      const rec = { contract, user, values: [] as (number | bigint)[] };
      inputs.push(rec);
      const b = {
        add16(v: number | bigint) {
          rec.values.push(v);
          return b;
        },
        encrypt: async () => ({ handles: [new Uint8Array([0xab, 0x01])], inputProof: new Uint8Array([0xcd]) }),
      };
      return b;
    },
    publicDecrypt: async (handles) => ({
      clearValues: { [handles[0]!.toUpperCase()]: 7n, [handles[1]!]: 12n },
      abiEncodedClearValues: '0xclear',
      decryptionProof: '0xproof',
    }),
  };
  return { relayer: async () => relayer, inputs };
}

describe('secret missions operator', () => {
  it('parses the public record and hides N until it is revealed', () => {
    expect(parseChainMission(DAY, raw({ target: 9n }))).toEqual({
      day: DAY,
      set: true,
      kind: 1,
      revealRequested: false,
      revealed: false,
      target: null,
      completions: null,
      submissions: 3,
    });
    const r = parseChainMission(DAY, raw({ revealRequested: true, revealed: true, target: 9n, completions: 4n }));
    expect([r.target, r.completions]).toEqual([9, 4]);
    expect(hexOf(new Uint8Array([0, 255]))).toBe('0x00ff');
    expect(hexOf('ABCD')).toBe('0xabcd');
  });

  it('encrypts the metric bound to the contract and the operator, keyed by the match id', async () => {
    const { contract, calls } = fakeContract();
    const { relayer, inputs } = fakeRelayer();
    const op = new ContractSecretMissions(ADDR, contract, OPERATOR, relayer);
    expect(op.address).toBe(ADDR.toLowerCase());
    expect(await op.submit(DAY, 'mat_1', P1, 42)).toBe('0xsubmit');
    expect(inputs).toEqual([{ contract: ADDR.toLowerCase(), user: OPERATOR, values: [42] }]);
    expect(calls).toEqual([['submit', DAY, sealedMatchKey('mat_1'), P1, '0xab01', '0xcd']]);
    await expect(op.submit(DAY, 'mat_1', P1, 70_000)).rejects.toThrow(RangeError);
    await expect(op.submit(DAY, 'mat_1', P1, 1.5)).rejects.toThrow(RangeError);
  });

  it('sets the mission and reveals with the KMS proof, requesting the reveal only once', async () => {
    const { contract, calls } = fakeContract();
    const { relayer } = fakeRelayer();
    const op = new ContractSecretMissions(ADDR, contract, OPERATOR, relayer);
    expect(await op.setMission(2)).toBe('0xsetMission');
    expect(await op.reveal(DAY)).toEqual({ target: 7, completions: 12 });
    expect(calls.slice(1)).toEqual([
      ['requestReveal', DAY],
      ['finalizeReveal', DAY, '0xclear', '0xproof'],
    ]);

    const again = fakeContract(raw({ revealRequested: true }));
    const op2 = new ContractSecretMissions(ADDR, again.contract, OPERATOR, relayer);
    await op2.reveal(DAY);
    expect(again.calls.map((c) => c[0])).toEqual(['finalizeReveal']);

    const done = fakeContract(raw({ revealRequested: true, revealed: true, target: 5n, completions: 1n }));
    const op3 = new ContractSecretMissions(ADDR, done.contract, OPERATOR, relayer);
    expect(await op3.reveal(DAY)).toEqual({ target: 5, completions: 1 });
    expect(done.calls).toEqual([]);
  });

  it('is off unless ZAMA_ENABLED, the address and (to send) a valid key are set', () => {
    const warnings: string[] = [];
    const log = { warn: (m: string) => warnings.push(m) };
    // Not deployed yet: no address, nothing at all.
    expect(secretMissionsAddress({})).toBeNull();
    expect(createSecretMissionReader({ ZAMA_ENABLED: '1' })).toBeNull();
    expect(createSecretMissionOperator({ ZAMA_ENABLED: '1', ZAMA_OPERATOR_PRIVATE_KEY: '0x' + '1'.repeat(64) }, log)).toBeNull();
    const env = { ZAMA_MISSIONS_ADDRESS: ADDR };
    expect(createSecretMissionReader(env)).toBeNull();
    expect(createSecretMissionReader({ ...env, ZAMA_ENABLED: '1' })?.address).toBe(ADDR.toLowerCase());
    expect(createSecretMissionOperator({ ...env, ZAMA_ENABLED: '1' }, log)).toBeNull();
    expect(createSecretMissionOperator({ ...env, ZAMA_ENABLED: '1', ZAMA_OPERATOR_PRIVATE_KEY: 'nope' }, log)).toBeNull();
    expect(warnings).toHaveLength(2);
    expect(warnings.join(' ')).not.toContain('nope');
    expect(createSecretMissionOperator({ ...env, ZAMA_ENABLED: '1', ZAMA_OPERATOR_PRIVATE_KEY: '0x' + '1'.repeat(64) }, log)?.address).toBe(ADDR.toLowerCase());
  });
});
