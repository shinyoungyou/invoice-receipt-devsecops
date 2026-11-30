// The app invoices for one business: the studio that owns the Stripe account.
// The seller name is server configuration, never request input, so a receipt
// cannot name a business other than the one that was paid.
export const DEFAULT_SELLER_NAME = 'asterisk*';
const SELLER_NAME_MAX = 200;

export function sellerNameFromEnv(env = process.env) {
  const name = env.SELLER_NAME?.trim() || DEFAULT_SELLER_NAME;
  if (name.length > SELLER_NAME_MAX) {
    throw new Error(`SELLER_NAME must be at most ${SELLER_NAME_MAX} characters.`);
  }
  return name;
}
