// Zama (FHEVM on Sepolia) routes for the Exchange's sealed-bid skill auctions (SkillAuction.sol).
// The bids, the ranking and the payments live on chain as ciphertexts; these routes only link a
// player's EVM address to the account and map an on-chain auction to the skill version it sells, so
// the worker can grant the winner the version once the chain finalizes the sale.
//
//   GET  /zama/evm-link                          { address | null }  the caller's linked address
//   PUT  /zama/evm-link    { address, signature } links it (personal_sign of evmLinkMessage)
//   GET  /zama/auctions    ?skillId=             registered auctions (public; open first)
//   POST /zama/auctions    { skillId, version, auctionId }  registers the caller's on-chain auction
//   GET  /zama/drip                              the test ETH drip: on or off, amount, next allowed
//   POST /zama/drip                              sends test ETH to the caller's linked address
//   GET  /zama/sponsor                           gas sponsorship status for the caller's linked address
//   POST /zama/sponsor/relay { target, data, deadline, signature, authorization? }  sponsors one call
//   GET  /zama/drops                             the caller's earned drops already turned into items
//   POST /zama/drops/:dropId/fulfil              grants the item for a drop the caller opened on chain
//   GET  /zama/health                            ZamaServerHealth (public; cached 30 s)
//
// /zama/health is the server's view of the Zama network (the Sepolia RPC, the relayer, the KMS key
// material and the operator account: ok or low, never the key) for the web's status chip. It answers
// 404 `zama_disabled` unless ZAMA_ENABLED is on (deps.zamaHealth).
// Auction routes answer 404 `auctions_disabled` unless ZAMA_ENABLED is on and SkillAuction is
// deployed (deps.auctions); drop routes 404 `drops_disabled` unless CosmeticDrops is deployed
// (deps.drops). The EVM link works either way. The sponsor routes are off (status
// `{ enabled: false }`, relay 404 `sponsor_disabled`) unless deps.sponsor is set: ZAMA_ENABLED,
// ZAMA_SPONSOR_KEY and the deployed delegate (docs/gas-sponsorship.md).
//
// The drip ("Get started on Sepolia") is on with ZAMA_ENABLED and a drip key (deps.drip); off, GET
// says `enabled: false` and POST answers 404 `drip_disabled`. One drip per account and per address
// a day and a global daily cap (ZamaDripsRepo: 429 `drip_cooldown` / `drip_daily_cap`); an address
// that already holds more than one drip gets nothing (`status: 'funded'`, no slot used).
//
// Cosmetic drops (CosmeticDrops.sol) are earned on ranked win milestones, never bought: realtime
// grants them on chain, the player peeks at and opens them from their wallet, and the fulfil route
// reads the opened rarity from the chain (verified there with the KMS proof) and grants a catalog
// item of that rarity. Nothing the client sends decides the rarity or the item.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import type { AccountRow, SkillAuctionRow } from '@skirm/db';
import {
  AuctionCheckError,
  SponsorError,
  auctionSkillRef,
  checkRegisteredAuction,
  fulfilDrop,
  fulfilledDrops,
  isDropId,
  verifyEvmLink,
  type AuctionReader,
  type DropsReader,
} from '@skirm/server';
import { z } from 'zod';
import { CurrentAccount, Public, mustAccount } from '../auth';
import { DEPS, type ApiDeps } from '../deps';
import { ApiError, notFound } from '../errors';
import { parse, skillId } from '../validation';

const evmAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const linkBody = z.object({ address: evmAddress, signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) }).strict();
const registerBody = z
  .object({
    skillId,
    version: z.number().int().min(1),
    auctionId: z.string().regex(/^[1-9][0-9]{0,30}$/),
  })
  .strict();
const listQuery = z.object({ skillId: skillId.optional() });
const hex = (max: number) => z.string().regex(/^0x[0-9a-fA-F]*$/).max(max);
const uintString = z.string().regex(/^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/);
const relayBody = z
  .object({
    target: evmAddress,
    // An input proof for a full sealed loadout is a few KB; 32 KB leaves room and bounds the work.
    data: hex(32_768),
    deadline: z.number().int().positive(),
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
    authorization: z
      .object({
        address: evmAddress,
        chainId: uintString,
        nonce: uintString,
        r: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
        s: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
        yParity: z.union([z.literal(0), z.literal(1)]),
      })
      .strict()
      .optional(),
  })
  .strict();

/** HTTP status per sponsor refusal: limits are 429, a gas spike 503, everything else the caller's request. */
function sponsorStatus(code: SponsorError['code']): number {
  if (code === 'rate_limited' || code === 'budget_exhausted') return 429;
  if (code === 'gas_price_too_high') return 503;
  return 422;
}

const dripDisabled = () => new ApiError(404, 'drip_disabled', 'the test ETH drip is not enabled on this server');
const disabled = () => new ApiError(404, 'auctions_disabled', 'sealed auctions are not enabled on this server');
const dropsDisabled = () => new ApiError(404, 'drops_disabled', 'cosmetic drops are not enabled on this server');

@Controller('zama')
export class ZamaController {
  constructor(@Inject(DEPS) private readonly deps: ApiDeps) {}

  private reader(): AuctionReader {
    if (!this.deps.auctions) throw disabled();
    return this.deps.auctions;
  }

  private dropsReader(): DropsReader {
    if (!this.deps.drops) throw dropsDisabled();
    return this.deps.drops;
  }

  @Get('health')
  @Public()
  async health() {
    if (!this.deps.zamaHealth) throw new ApiError(404, 'zama_disabled', 'Zama is not enabled on this server');
    return this.deps.zamaHealth.report();
  }

  @Get('evm-link')
  async evmLink(@CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    return { address: account.evmAddress ?? null };
  }

  @Put('evm-link')
  async linkEvm(@Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const b = parse(linkBody, body);
    if (!verifyEvmLink(account.id, b.address, b.signature))
      throw new ApiError(422, 'invalid_signature', 'the signature does not prove this address');
    const res = await this.deps.repos.accounts.linkEvmAddress(account.id, b.address);
    if (!res.ok) throw new ApiError(409, 'evm_address_taken', 'this address is linked to another account');
    return { address: b.address.toLowerCase() };
  }

  @Get('drip')
  async dripStatus(@CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const drip = this.deps.drip;
    if (!drip) return { enabled: false };
    const next = await this.deps.repos.drips.nextAt(account.id, account.evmAddress ?? null, this.now());
    return {
      enabled: true,
      amountWei: drip.amountWei.toString(),
      address: account.evmAddress ?? null,
      nextAt: next && next > this.now() ? next.toISOString() : null,
    };
  }

  @Post('drip')
  @HttpCode(200)
  async sendDrip(@CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const drip = this.deps.drip;
    if (!drip) throw dripDisabled();
    const address = account.evmAddress;
    if (!address) throw new ApiError(422, 'evm_link_required', 'link an EVM address first');
    const { repos } = this.deps;
    let balance: bigint;
    let reserve: bigint;
    try {
      [balance, reserve] = await Promise.all([drip.sender.balanceOf(address), drip.sender.balanceOf(drip.sender.address)]);
    } catch {
      throw new ApiError(503, 'chain_unavailable', 'Sepolia RPC is unavailable, try again');
    }
    // Already enough for many confidential transactions: keep the drip for someone who needs it.
    if (balance > drip.amountWei) return { status: 'funded', address, balanceWei: balance.toString() };
    // The drip wallet keeps at least one more drip's worth for gas and the next player.
    if (reserve < drip.amountWei * 2n)
      throw new ApiError(503, 'drip_empty', 'the test ETH drip is empty, use the public faucet');
    const row = await repos.drips.reserve({ accountId: account.id, address, amountWei: drip.amountWei, dailyCap: drip.dailyCap, now: this.now() });
    let txHash: string;
    try {
      ({ txHash } = await drip.sender.send(address, drip.amountWei));
    } catch {
      await repos.drips.markFailed(row.id);
      throw new ApiError(503, 'chain_unavailable', 'the drip could not be sent, try again');
    }
    await repos.drips.markSent(row.id, txHash);
    return { status: 'sent', address, amountWei: drip.amountWei.toString(), txHash };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  @Get('auctions')
  @Public()
  async list(@Query() query: unknown) {
    const reader = this.reader();
    const q = parse(listQuery, query);
    const { repos } = this.deps;
    const rows = (q.skillId ? await repos.auctions.ofSkill(q.skillId) : await repos.auctions.listRecent()).filter(
      (r) => r.contractAddress === reader.address,
    );
    return { contract: reader.address, auctions: await this.views(rows) };
  }

  @Post('auctions')
  @HttpCode(201)
  async register(@Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const reader = this.reader();
    const b = parse(registerBody, body);
    const { repos } = this.deps;
    if (!account.evmAddress) throw new ApiError(422, 'evm_link_required', 'link an EVM address first');
    const v = await repos.skills.get(b.skillId, b.version);
    if (!v) throw notFound('skill');
    if (!(await repos.skills.owns(account.id, b.skillId, b.version)))
      throw new ApiError(403, 'forbidden', 'only the owner can auction this skill');
    if (v.accountBound || v.status === 'draft' || !v.tokenId)
      throw new ApiError(422, 'not_minted', 'only minted skill versions can be auctioned');
    if (await repos.market.activeListing(b.skillId, b.version))
      throw new ApiError(409, 'listed', 'cancel the fixed-price listing before auctioning this version');
    if (await repos.auctions.openFor(b.skillId, b.version))
      throw new ApiError(409, 'auction_open', 'this version is already on auction');
    let chain;
    try {
      chain = await checkRegisteredAuction(reader, {
        auctionId: BigInt(b.auctionId),
        sellerAddress: account.evmAddress,
        skillId: b.skillId,
        version: b.version,
        nowMs: Date.now(),
      });
    } catch (err) {
      if (err instanceof AuctionCheckError) throw new ApiError(422, err.code, err.message);
      throw new ApiError(503, 'chain_unavailable', 'Sepolia RPC is unavailable, try again');
    }
    const row = await repos.auctions.register({
      contractAddress: reader.address,
      chainAuctionId: b.auctionId,
      skillId: b.skillId,
      version: b.version,
      sellerId: account.id,
      skillRef: auctionSkillRef(b.skillId, b.version),
      endsAt: new Date(chain.endTime * 1000),
    });
    const [view] = await this.views([row]);
    return view;
  }

  @Get('sponsor')
  async sponsorStatus(@CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const sponsor = this.deps.sponsor;
    if (!sponsor) return { enabled: false };
    if (!account.evmAddress) return { enabled: true, linked: false, delegate: sponsor.delegate };
    try {
      return { ...(await sponsor.status(account.id, account.evmAddress)), linked: true };
    } catch {
      throw new ApiError(503, 'chain_unavailable', 'Sepolia RPC is unavailable, try again');
    }
  }

  @Post('sponsor/relay')
  @HttpCode(202)
  async sponsorRelay(@Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const sponsor = this.deps.sponsor;
    if (!sponsor) throw new ApiError(404, 'sponsor_disabled', 'gas sponsorship is not enabled on this server');
    const b = parse(relayBody, body);
    // Only the caller's own linked address: the sponsor's limits are per account and per address.
    if (!account.evmAddress) throw new ApiError(422, 'evm_link_required', 'link an EVM address first');
    try {
      const res = await sponsor.relay({ accountId: account.id, address: account.evmAddress, ...b });
      return { txHash: res.txHash, contract: res.call.contract, fn: res.call.fn };
    } catch (err) {
      if (err instanceof SponsorError) throw new ApiError(sponsorStatus(err.code), err.code, err.message);
      throw new ApiError(503, 'chain_unavailable', 'Sepolia RPC is unavailable, try again');
    }
  }

  /** The CosmeticDrops address and the item each of the caller's opened drops gave, by drop id. */
  @Get('drops')
  async drops(@CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const reader = this.dropsReader();
    const rows = await this.deps.repos.cosmetics.ownedRows(account.id);
    return { contract: reader.address, address: account.evmAddress ?? null, fulfilled: fulfilledDrops(rows) };
  }

  /**
   * Grants the item for a drop the caller opened on chain (status Claimed, so its rarity came through
   * the KMS proof). Idempotent: a fulfilled drop answers with the item it gave. 422
   * `evm_link_required`, 404 unknown drop, 403 `not_your_drop`, 409 `not_claimed`.
   */
  @Post('drops/:dropId/fulfil')
  @HttpCode(200)
  async fulfil(@Param('dropId') dropId: string, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const reader = this.dropsReader();
    if (!isDropId(dropId)) throw notFound('drop');
    if (!account.evmAddress) throw new ApiError(422, 'evm_link_required', 'link an EVM address first');
    // A failed chain read is a 503; anything else (the database) stays a 500.
    const chain: DropsReader = {
      address: reader.address,
      getDrop: (id) =>
        reader.getDrop(id).catch(() => {
          throw new ApiError(503, 'chain_unavailable', 'Sepolia RPC is unavailable, try again');
        }),
    };
    const res = await fulfilDrop(chain, this.deps.repos.cosmetics, { accountId: account.id, evmAddress: account.evmAddress, dropId });
    if (!res.ok) {
      if (res.error === 'unknown_drop') throw notFound('drop');
      throw new ApiError(res.error === 'not_your_drop' ? 403 : 409, res.error, res.message);
    }
    const owned = await this.deps.repos.cosmetics.owned(account.id);
    return { dropId: dropId.toLowerCase(), roll: res.roll, rarity: res.rarity, itemId: res.itemId, already: res.already, owned };
  }

  /** Public auction cards: the skill's public name, the seller's handle, the outcome once known. */
  private async views(rows: SkillAuctionRow[]) {
    const { repos } = this.deps;
    const versions = await repos.skills.getMany(rows.map((r) => ({ id: r.skillId, version: r.version })));
    const nameOf = new Map(versions.map((v) => [`${v.id}:${v.version}`, v.name]));
    const handles = new Map<string, string>();
    for (const id of new Set(rows.flatMap((r) => [r.sellerId, ...(r.buyerId ? [r.buyerId] : [])]))) {
      const a = await repos.accounts.get(id);
      if (a) handles.set(id, a.handle);
    }
    return rows.map((r) => ({
      id: r.id,
      auctionId: r.chainAuctionId,
      skill: { id: r.skillId, version: r.version, name: nameOf.get(`${r.skillId}:${r.version}`) ?? null },
      seller: { id: r.sellerId, handle: handles.get(r.sellerId) ?? null },
      endsAt: r.endsAt.toISOString(),
      status: r.status,
      /** Clearing price in cSKIRM base units (null until the chain finalized a sale). */
      price: r.price,
      winnerAddress: r.winnerAddress,
      buyer: r.buyerId ? { id: r.buyerId, handle: handles.get(r.buyerId) ?? null } : null,
    }));
  }
}
