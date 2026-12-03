// Agent rentals paid in cSKIRM with sealed prices (Zama, AgentRentals.sol on Sepolia). The price,
// the payment and the refund live on chain as ciphertexts; these routes only map an on-chain offer
// to the agent it rents and turn a verified `Rented` event into a one-match pass (the same pass a
// NEAR or credit rental gets: rentals.controller.ts, used up when the match ends).
//
//   GET  /zama/rentals                         sealed offers of other players (no price: it is sealed)
//   POST /zama/rentals/offers   { agentId, txHash }  registers the caller's posted offer
//   POST /zama/rentals/passes   { txHash }           records the passes a confirm tx granted the caller
//
// Ending an offer: AgentRentals.withdrawOffer on chain, then PUT /agents/:id/rental { priceYocto: null }.
// Every route answers 404 `rentals_disabled` unless ZAMA_ENABLED is on and AgentRentals is deployed.
import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { RepoError, type AccountRow } from '@skirm/db';
import { RentalCheckError, checkPostedOffer, checkRentedPasses, rentalPassKey, type RentalsReader } from '@skirm/server';
import { z } from 'zod';
import { CurrentAccount, mustAccount } from '../auth';
import { DEPS, type ApiDeps } from '../deps';
import { ApiError, notFound } from '../errors';
import { agentId, parse } from '../validation';

const txHash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const offerBody = z.object({ agentId, txHash }).strict();
const passBody = z.object({ txHash }).strict();

const disabled = () => new ApiError(404, 'rentals_disabled', 'sealed rentals are not enabled on this server');

/** HTTP status for each chain check refusal. */
const CHECK_STATUS: Record<RentalCheckError['code'], number> = {
  tx_pending: 409,
  tx_failed: 422,
  no_offer: 422,
  wrong_owner: 422,
  offer_inactive: 409,
  no_rental: 422,
  wrong_renter: 422,
};

@Controller('zama/rentals')
export class ZamaRentalsController {
  constructor(@Inject(DEPS) private readonly deps: ApiDeps) {}

  private reader(): RentalsReader {
    if (!this.deps.sealedRentals) throw disabled();
    return this.deps.sealedRentals;
  }

  /** Runs a chain check, mapping its refusals to api errors and an RPC failure to 503. */
  private async check<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof RentalCheckError) throw new ApiError(CHECK_STATUS[err.code], err.code, err.message);
      throw new ApiError(503, 'chain_unavailable', 'Sepolia RPC is unavailable, try again');
    }
  }

  @Get()
  async offers(@CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const reader = this.reader();
    const rows = await this.deps.repos.rentals.offers({ excludeOwner: account.id, sealedOn: reader.address });
    return {
      contract: reader.address,
      offers: rows.map((o) => ({
        offerId: o.offerId,
        chainOfferId: o.chainOfferId,
        agentId: o.agentId,
        name: o.name,
        role: o.role,
        vision: o.vision,
        comms: o.comms,
        tier: o.tier,
        ownerHandle: o.ownerHandle,
      })),
    };
  }

  @Post('offers')
  @HttpCode(201)
  async register(@Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const reader = this.reader();
    const b = parse(offerBody, body);
    if (!account.evmAddress) throw new ApiError(422, 'evm_link_required', 'link an EVM address first');
    const agent = await this.deps.repos.agents.get(b.agentId);
    if (!agent || agent.ownerId !== account.id) throw notFound('agent');
    const chainOfferId = await this.check(() => checkPostedOffer(reader, { txHash: b.txHash, ownerAddress: account.evmAddress!, agentId: b.agentId }));
    try {
      const offer = await this.deps.repos.rentals.setSealedOffer({
        ownerId: account.id,
        agentId: b.agentId,
        contractAddress: reader.address,
        chainOfferId: chainOfferId.toString(),
      });
      return { offer: { offerId: offer.id, agentId: offer.agentId, chainOfferId: offer.chainOfferId, active: offer.active } };
    } catch (err) {
      if (err instanceof RepoError && err.code === 'duplicate_offer') throw new ApiError(409, err.code, err.message);
      if (err instanceof RepoError && err.code === 'not_found') throw notFound('agent');
      throw err;
    }
  }

  @Post('passes')
  @HttpCode(200)
  async rented(@Body() body: unknown, @CurrentAccount() acc?: AccountRow) {
    const account = mustAccount(acc);
    const reader = this.reader();
    const b = parse(passBody, body);
    if (!account.evmAddress) throw new ApiError(422, 'evm_link_required', 'link an EVM address first');
    const granted = await this.check(() => checkRentedPasses(reader, { txHash: b.txHash, renterAddress: account.evmAddress! }));
    const { rentals } = this.deps.repos;
    const passes = [];
    for (const g of granted) {
      // A rental paid before the owner withdrew is still honoured: the offer row stays, inactive.
      const offer = await rentals.offerByChain(reader.address, g.offerId.toString());
      if (!offer) throw new ApiError(422, 'unknown_offer', 'this on-chain offer was never listed on skirm');
      try {
        const pass = await rentals.record({
          offerId: offer.id,
          renterId: account.id,
          // The price stays sealed: the pass records none.
          priceYocto: '0',
          feeYocto: '0',
          ownerProceedsYocto: '0',
          txHash: rentalPassKey(reader.address, g.passId),
        });
        passes.push({ rentalId: pass.id, offerId: pass.offerId, agentId: pass.agentId, passId: g.passId.toString(), matchId: pass.matchId, createdAt: pass.createdAt.toISOString() });
      } catch (err) {
        if (err instanceof RepoError && (err.code === 'duplicate_tx' || err.code === 'own_agent')) throw new ApiError(409, err.code, err.message);
        throw err;
      }
    }
    return { passes };
  }
}
