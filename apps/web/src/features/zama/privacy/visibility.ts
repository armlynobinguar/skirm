// Who can read each confidential value, and when. Taken from the contracts' ACLs (FHE.allow and
// FHE.makePubliclyDecryptable in packages/fhevm/contracts): change a contract's ACL, change this too.
// "Share 🔒" (features/zama/disclosure) adds one address to one value's ACL from the holder's wallet.
export interface VisibilityRow {
  value: string;
  /** Who can decrypt it, and when. */
  who: string;
  /** sealed: some people never can; open: public once its moment comes. */
  state: 'sealed' | 'open';
}

export const VISIBILITY = {
  credits: [
    { value: 'Your balance', who: 'Only your wallet, plus any address you share that one balance with (Share 🔒).', state: 'sealed' },
    { value: 'The amount of a transfer', who: 'Only the two wallets. That a transfer happened is public.', state: 'sealed' },
  ],
  loadout: [
    { value: 'Your picks', who: 'On chain, only your wallet until both crews have sealed. Then everyone, both at once.', state: 'open' },
    { value: 'Your stake', who: 'Only your wallet, for good. Everyone learns whether it counted.', state: 'sealed' },
  ],
  stakes: [
    { value: 'Each stake', who: 'Only the player who staked it. Whether it counted is public.', state: 'sealed' },
    { value: 'Each payout', who: 'Only the player who was paid.', state: 'sealed' },
    { value: 'Who won', who: 'Everyone, once the match is settled.', state: 'open' },
  ],
  randomness: [
    { value: 'The match seed', who: 'Nobody until both crews have sealed. Then everyone.', state: 'open' },
    { value: 'Each supply drop', who: 'Nobody until it is due, not even the game server. Then everyone.', state: 'open' },
  ],
  fog: [
    { value: 'Your scout and your traps', who: 'Only you during the game.', state: 'open' },
    { value: 'Your vial ping', who: 'Only you during the game. The ping between scouts is read by both players.', state: 'open' },
    { value: 'Your last move', who: 'Only you can decrypt what you sent, until the game ends.', state: 'open' },
    { value: 'Where the vial is', who: 'Nobody during the game.', state: 'open' },
    { value: 'A trap went off, the vial was taken, a win', who: 'Everyone, after each round.', state: 'open' },
    { value: 'Everything, once the game ends', who: 'Everyone, with a proof.', state: 'open' },
  ],
  auction: [
    { value: 'Your bid', who: 'Only your wallet, for good, plus any address you share it with. The second-highest bid becomes the public price.', state: 'sealed' },
    { value: 'The running highest bid', who: 'Nobody while bidding is open.', state: 'sealed' },
    { value: 'A sealed reserve', who: 'Only the seller, unless it becomes the price.', state: 'sealed' },
    { value: 'The winner and the price', who: 'Everyone, after the close.', state: 'open' },
    { value: 'How many bid, and from which wallets', who: 'Everyone.', state: 'open' },
  ],
  rental: [
    { value: 'The price per match', who: 'Only the owner, for good.', state: 'sealed' },
    { value: 'What a renter paid', who: 'Only that renter, for good. Change comes back on its own.', state: 'sealed' },
    { value: 'That a rental happened, and who rented', who: 'Everyone.', state: 'open' },
    { value: "The agent's skills", who: 'Only the owner. The renter fields the agent without seeing them.', state: 'sealed' },
  ],
  predictions: [
    { value: 'Your side and stake', who: 'Only your wallet, for good.', state: 'sealed' },
    { value: 'Your payout', who: 'Only your wallet.', state: 'sealed' },
    { value: 'The two totals', who: 'Nobody while predictions are open. Then everyone.', state: 'open' },
    { value: 'Which wallets predicted and claimed', who: 'Everyone.', state: 'open' },
  ],
  prizes: [
    { value: 'The season pool', who: 'Nobody, not even the game server. The split is public, so an open pool would give every prize away.', state: 'sealed' },
    { value: 'What you added to the pool', who: 'Only your wallet.', state: 'sealed' },
    { value: 'Each prize', who: 'Only the winner who was paid it.', state: 'sealed' },
    { value: 'Who placed, and how many added to the pool', who: 'Everyone.', state: 'open' },
  ],
  ladder: [
    { value: 'Your exact rating', who: 'Only your wallet, plus any address you share that one value with (Share 🔒). Not skirm, not the game server.', state: 'sealed' },
    { value: 'Each rating change', who: 'Only your wallet: you see the new number, nobody sees the step.', state: 'sealed' },
    { value: '"Close enough to pair?"', who: 'Only the game server, as one yes or no. Never the ratings behind it.', state: 'sealed' },
    { value: 'Your tier (Bronze to Master)', who: 'Everyone, once a report changes it and the tier is revealed with a proof.', state: 'open' },
    { value: 'Your match count and the results reported', who: 'Everyone.', state: 'open' },
  ],
  polls: [
    { value: 'Your vote', who: 'Only your wallet, for good. Not the game, not the operator.', state: 'sealed' },
    { value: 'The running tallies', who: 'Nobody while the vote is open.', state: 'sealed' },
    { value: 'The totals', who: 'Everyone, once the vote closes, with a proof.', state: 'open' },
    { value: 'How many voted, and from which wallets', who: 'Everyone.', state: 'open' },
  ],
  royalties: [
    { value: 'What your skills earned', who: 'Only your wallet. Not the players who won with them, not the game server.', state: 'sealed' },
    { value: 'What you claimed', who: 'Only your wallet.', state: 'sealed' },
    { value: 'The royalty pool', who: 'Nobody, not even the platform owner.', state: 'sealed' },
    { value: 'That your skill earned after a win, and that you claimed', who: 'Everyone (each is a transaction).', state: 'open' },
  ],
  benchmarks: [
    { value: 'The seed', who: 'Only the platform operator until the results are posted, or the reveal window passes. Then everyone.', state: 'open' },
    { value: 'The prompt hash, results hash and score', who: 'Everyone.', state: 'open' },
  ],
  drops: [
    { value: 'What is in your drop (its rarity)', who: 'Only your wallet, not skirm, until you open it. Never opened: nobody else, for good.', state: 'sealed' },
    { value: 'That you earned a drop, and when', who: 'Everyone (the grant transaction).', state: 'open' },
    { value: 'The rarity of an opened drop', who: 'Everyone, with a proof.', state: 'open' },
  ],
  tournament: [
    { value: 'The bracket seed', who: 'Nobody until the last seat is taken, not even skirm. Then everyone, with a KMS proof.', state: 'open' },
    { value: 'Your entry transfer', who: 'Only your wallet. Whether it arrived in full is public once the seed is revealed.', state: 'sealed' },
    { value: 'The prize pool', who: 'Only the contract (it is the fee times the paid seats).', state: 'sealed' },
    { value: 'Your prize', who: 'Only your wallet.', state: 'sealed' },
    { value: 'Entrants, bracket and results', who: 'Everyone.', state: 'open' },
  ],
} as const satisfies Record<string, readonly VisibilityRow[]>;

export type VisibilityTopic = keyof typeof VISIBILITY;
