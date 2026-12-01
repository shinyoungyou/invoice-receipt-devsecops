// DEMO ONLY: lives on the demo/sonar-fail branch and is never merged.
//
// An untested helper for the SonarQube quality gate demo. It has NO tests,
// so coverage on new code drops below the gate's 80% and the gate fails.
// Adding tests for it (tests/late-fee.test.js) turns the gate green again.

const GRACE_DAYS = 7;
const DAILY_RATE_BPS = 5; // 0.05% of the invoice total per day late
const MAX_FEE_BPS = 1000; // never more than 10% of the total

export function daysLate(dueDate, today = new Date()) {
  const due = new Date(dueDate);
  if (Number.isNaN(due.getTime())) return 0;
  const msPerDay = 24 * 60 * 60 * 1000;
  const days = Math.floor((today.getTime() - due.getTime()) / msPerDay);
  return days > 0 ? days : 0;
}

export function lateFeeCents(totalCents, dueDate, today = new Date()) {
  const late = daysLate(dueDate, today) - GRACE_DAYS;
  if (late <= 0 || totalCents <= 0) return 0;
  const feeBps = Math.min(late * DAILY_RATE_BPS, MAX_FEE_BPS);
  return Math.round((totalCents * feeBps) / 10000);
}

export function describeLateFee(totalCents, dueDate, today = new Date()) {
  const fee = lateFeeCents(totalCents, dueDate, today);
  if (fee === 0) return 'No late fee.';
  const days = daysLate(dueDate, today);
  return `${days} days late: a late fee of $${(fee / 100).toFixed(2)} CAD applies.`;
}
