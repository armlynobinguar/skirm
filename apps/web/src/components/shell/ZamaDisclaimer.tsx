// The disclaimer the Zama Developer Program asks every entry to show in the app (and the README).
// Rendered at the foot of every screen: the app shell's and S01's.
export const ZAMA_DISCLAIMER = 'This project is not audited, endorsed or operated by Zama. Use at your own risk.';

export function ZamaDisclaimer({ className = 'app-disclaimer' }: { className?: string }) {
  return (
    <p className={className} data-testid="zama-disclaimer">
      {ZAMA_DISCLAIMER}
    </p>
  );
}
