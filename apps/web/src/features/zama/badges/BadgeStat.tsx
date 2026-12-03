'use client';
// "Reveal the stat" on a Sepolia achievement badge. The number behind the badge (the exact win
// count, streak, fastest goal) is an euint32 only the holder can decrypt: the wallet signs an
// EIP-712 user-decrypt request and the Zama KMS re-encrypts the value to a key in this tab. The
// connected wallet has to be the badge's holder (the EVM address linked to the account).
import { Button } from '@skirm/ui';
import { useState } from 'react';
import { errorMessage } from '@/features/zama/credits/CSkirmBalance';
import { shortAddress } from '@/features/zama/credits/credits';
import { isZeroHandle, userDecryptUint } from '@/lib/zama/fhe';
import { getFhevmInstance } from '@/lib/zama/relayer';
import { connectEvmWallet } from '@/lib/zama/wallet';
import { badgesAddress, readStatHandle } from './badges';
import s from './badges.module.css';

export interface BadgeStatProps {
  achievementId: string;
  /** The holder's address (the badge's owner). */
  owner: string;
}

export function BadgeStat({ achievementId, owner }: BadgeStatProps) {
  const [value, setValue] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reveal = async () => {
    setBusy(true);
    setError(null);
    try {
      const conn = await connectEvmWallet();
      if (conn.address.toLowerCase() !== owner.toLowerCase()) {
        setError(`Only the holder can reveal it: switch your wallet to ${shortAddress(owner)}.`);
        return;
      }
      const handle = await readStatHandle(conn.provider, conn.address, achievementId);
      if (isZeroHandle(handle)) {
        setError('The badge is not on chain yet. Try again in a moment.');
        return;
      }
      const instance = await getFhevmInstance(conn.eip1193);
      setValue(await userDecryptUint(instance, conn.signer, { handle, contractAddress: badgesAddress() }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={s.stat} data-testid={`achievement-${achievementId}-stat`}>
      {value === null ? (
        <Button size="sm" variant="ghost" icon="lock" loading={busy} onClick={() => void reveal()} data-testid={`achievement-${achievementId}-reveal`}>
          Reveal the stat
        </Button>
      ) : (
        <span className={s.value} data-testid={`achievement-${achievementId}-stat-value`}>
          Stat: {value.toString()} <span className={s.only}>(only you can see this)</span>
        </span>
      )}
      {error ? (
        <span className={s.error} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
