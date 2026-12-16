/**
 * Customer store-credit journal lines.
 * A deposit debits cash/bank and credits liability 2200.
 * A reversal swaps those lines and leaves the original journal in place.
 */
const { toHalalas, fromHalalas } = require('./money');

const signedLines = (amount, first, second) => {
  const amountHalalas = toHalalas(amount);
  if (amountHalalas <= 0) return [];
  const value = fromHalalas(amountHalalas);
  return [
    { accountId: first, debit: value, credit: 0 },
    { accountId: second, debit: 0, credit: value },
  ];
};

/** Dr cash/bank, Cr 2200. */
const buildStoreCreditDepositJournalLines = ({ amount, cashId, liabilityId }) => (
  signedLines(amount, cashId, liabilityId)
);

/** Dr 2200, Cr cash/bank — the deposit with the sides swapped. */
const buildStoreCreditDepositReversalJournalLines = ({ amount, cashId, liabilityId }) => (
  signedLines(amount, liabilityId, cashId)
);

/** True when reversing this deposit would take the wallet below zero. */
const reversalExceedsWallet = (depositAmount, balanceAmount) => (
  toHalalas(depositAmount) > toHalalas(balanceAmount)
);

module.exports = {
  buildStoreCreditDepositJournalLines,
  buildStoreCreditDepositReversalJournalLines,
  reversalExceedsWallet,
};
