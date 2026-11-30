import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, onTestFinished } from 'vitest';
import sitemap from '@/app/sitemap';
import { config } from '@/lib/config';
import { routes } from '@/lib/routes';
import { PrivacyDoc, TermsDoc } from './LegalDoc';

/** The NEAR wording (legacy, off by default), for this test only. */
function nearOn() {
  config.near.enabled = true;
  onTestFinished(() => {
    config.near.enabled = false;
  });
}

describe('terms and privacy', () => {
  it('with NEAR off (the default) describe the Zama build on Sepolia, with no NEAR', () => {
    render(<TermsDoc />);
    const terms = screen.getByTestId('legal-terms');
    expect(within(terms).getByTestId('legal-draft')).toHaveTextContent(/Sepolia testnet/);
    expect(terms).toHaveTextContent(/sealed bids in cSKIRM/);
    expect(terms).not.toHaveTextContent(/NEAR|NFT|Renting/);
    render(<PrivacyDoc />);
    const privacy = screen.getByTestId('legal-privacy');
    expect(privacy).toHaveTextContent(/The Sepolia blockchain is public and permanent/);
    expect(privacy).toHaveTextContent(/Delete:/);
    expect(privacy).not.toHaveTextContent(/NEAR/);
  });

  it('states the rules: testnet, credits, fees, rentals, final transactions, and links the privacy policy', () => {
    nearOn();
    render(<TermsDoc />);
    const doc = screen.getByTestId('legal-terms');
    expect(within(doc).getByTestId('legal-draft')).toHaveTextContent(/testnet/i);
    expect(doc).toHaveTextContent('5% platform fee');
    expect(doc).toHaveTextContent(/Renting another player/);
    expect(doc).toHaveTextContent(/cannot reverse a purchase or a rental on chain/);
    expect(within(doc).getByRole('link', { name: 'privacy policy' })).toHaveAttribute('href', routes.privacy());
  });

  it('says what is stored, who sees it, and how to export or delete it', () => {
    nearOn();
    render(<PrivacyDoc />);
    const doc = screen.getByTestId('legal-privacy');
    expect(doc).toHaveTextContent(/encrypted at rest/);
    expect(doc).toHaveTextContent(/AI model provider/);
    expect(doc).toHaveTextContent(/public and permanent/);
    expect(doc).toHaveTextContent(/Export:/);
    expect(doc).toHaveTextContent(/Delete:/);
    expect(within(doc).getByRole('link', { name: 'terms' })).toHaveAttribute('href', routes.terms());
  });

  it('are in the sitemap', () => {
    const urls = sitemap().map((e) => e.url);
    expect(urls.some((u) => u.endsWith('/terms'))).toBe(true);
    expect(urls.some((u) => u.endsWith('/privacy'))).toBe(true);
    // Sign-in-only screens stay out: a crawler would only see the sign-in prompt.
    expect(urls.some((u) => u.endsWith('/play') || u.endsWith('/puzzles'))).toBe(false);
  });
});
