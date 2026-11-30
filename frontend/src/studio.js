// The one business this app invoices for. Every invoice is issued by the
// studio, and payments go to the studio's Stripe account, so the seller name
// is fixed here instead of being typed on each invoice.
export const STUDIO = Object.freeze({
  name: 'asterisk*',
  tagline: 'Web & design studio · Vancouver, BC'
});
