// Judge mode: the steps of the 3-minute tour of what skirm keeps encrypted on Zama (Sepolia) and
// what it makes public. Each step opens a page, spotlights the element marked `data-tour="<target>"`
// and says, in one place, what is encrypted, what is public and why that needs FHE.
// Keep the copy factual and in line with packages/fhevm/README.md and privacy/visibility.ts (which
// mirror the contracts' ACLs): change a contract's ACL, check this too.
import type { VisibilityTopic } from '@/features/zama/privacy/visibility';
import { routes } from '@/lib/routes';

/** verify/sealedFixture's SEALED_FIXTURE_ID, spelled out so the tour does not load the engine (a test pins it). */
export const TOUR_FIXTURE_ID = 'fixture-sealed-round';

export interface TourStep {
  id: string;
  title: string;
  /** The page to open, or null to stay on the current one. */
  route: string | null;
  /** The `data-tour` value of the element to spotlight. */
  target: string;
  encrypted: string;
  public: string;
  /** One line: why this takes FHE rather than a public chain or commit-reveal. */
  whyFhe: string;
  /** Context shown under the lines (what the page is, where the live version appears). */
  note?: string;
  /** Said with "nothing to show here right now" when the element is not on the page. */
  missing?: string;
  /** A "Who can see this?" panel shown in the card itself when the element is not on the page. */
  preview?: VisibilityTopic;
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: 'sealed-match',
    title: 'A sealed match',
    route: routes.verify(TOUR_FIXTURE_ID),
    target: 'sealed-check-commitments',
    encrypted:
      "Each side's crew, skills and talk tiers until both sides have sealed. Each side's cSKIRM stake, for good.",
    public:
      'That a side has sealed. Once both have, both loadouts and the match seed open together, with a KMS proof. The seed is drawn with FHE.randEuint64 in the transaction that seals the second loadout.',
    whyFhe:
      'On a public chain the second player could read the first commit and counter it, and a seed drawn in the open could be known, or ground, before the match starts.',
    note: 'This is a labelled fixture: a real engine match with the SkirmMatch record it would leave behind. A sealed match links here from its debrief.',
    missing: 'The sealed-round check is off on this build.',
  },
  {
    id: 'verify',
    title: 'Anyone can verify a round',
    route: routes.verify(TOUR_FIXTURE_ID),
    target: 'sealed-verify',
    encrypted:
      'Stakes and payouts. The check confirms their handles were never opened; only "stake ok" yes or no is shown.',
    public:
      'The seed, each supply drop, both revealed crews, the anchored log hash and the winner, read from SkirmMatch with no wallet.',
    whyFhe:
      'Every opened value went through FHE.checkSignatures on chain, so your browser checks the log against Sepolia, not against skirm.',
    note: "The fixture's tampered copies (wrong seed, wrong drop, edited log…) show each check failing.",
    missing: 'The sealed-round check is off on this build.',
  },
  {
    id: 'auctions',
    title: 'Sealed-bid skill auctions',
    route: routes.market(),
    target: 'sealed-auctions',
    encrypted:
      'Every bid and raise (only the bidder can decrypt it), the running highest and second-highest bids, and a sealed reserve (only the seller).',
    public:
      'How many addresses bid, and which. After the close, only the winner and the clearing price (the second-highest bid or the reserve).',
    whyFhe:
      'The contract ranks bids on ciphertexts, so there is no leader to snipe and a losing bid is never opened.',
    missing: 'No sealed auction is open or recently closed, so the Exchange hides the row.',
  },
  {
    id: 'predictions',
    title: 'Sealed predictions',
    route: routes.docs('predictions'),
    target: 'doc-predictions',
    encrypted:
      "Each spectator's side and stake, for good. The two running totals while betting is open. Each payout (a loser's is an encrypted 0).",
    public:
      'Which addresses predicted, and how many. At tick 30 the two totals open with a KMS proof; a single prediction never does.',
    whyFhe:
      'Each stake is added to both totals under FHE.select, so a prediction looks the same on chain whichever side it backs.',
    note: 'The live "Predict 🔒" panel appears over the board when you watch a live PvP match. This page explains it.',
  },
  {
    id: 'fog',
    title: 'Fog Skirm, fully on chain',
    route: routes.fog(),
    target: 'fog-why',
    encrypted:
      'Every move, both scouts, both trap sets and the seed vial. Only you can decrypt your own scout, traps and vial ping; nobody can decrypt the moves or the vial.',
    public:
      'Per round: a trap went off, the vial is carried, the winner. When the game ends every hidden value opens, so anyone can replay it.',
    whyFhe:
      'Each round compares hidden values (is a scout on a trap, on the vial?), which commit-reveal cannot do without revealing them.',
    missing: 'Fog Skirm is off on this build.',
  },
  {
    id: 'credits',
    title: 'cSKIRM, a confidential token',
    route: routes.credits(),
    target: 'cskirm',
    encrypted:
      'Every balance and every transfer amount (ERC-7984). The total supply is a ciphertext too.',
    public:
      'That a transfer happened, and between which addresses. The faucet amount and its cooldown.',
    whyFhe:
      'A transfer from a short balance moves 0 instead of reverting, so not even a failed transfer tells anyone what you hold.',
    missing:
      'This card needs a signed-in account (signing in needs no wallet). Reading your balance needs an EVM wallet on Sepolia.',
  },
  {
    id: 'who-can-see',
    title: 'Who can see this?',
    route: null,
    target: 'who-can-see',
    encrypted: 'Each Zama panel lists its sealed values (🔒) and who alone can decrypt them.',
    public: 'And the values that open (✅), and when they do.',
    whyFhe:
      'Decryption rights are an on-chain ACL per ciphertext (FHE.allow), so who can read a value is a contract rule, not a server setting.',
    note: 'The lists are taken from the contracts’ ACLs.',
    missing: 'This page has no Zama panel open, so here is the one on a sealed auction.',
    preview: 'auction',
  },
];
