// The one business this app invoices for, used for display. The backend sets
// the seller on each invoice from its SELLER_NAME setting (default asterisk*),
// so the form never sends a seller name.
export const STUDIO = Object.freeze({
  name: 'asterisk*',
  tagline: 'Web & design studio · Vancouver, BC'
});
