const { toHalalas, fromHalalas } = require('./money');

/** A blank drawer count is unknown. It is not a counted zero. */
const isBlankCount = (value) => {
  if (value == null) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  return false;
};

/**
 * difference = counted − expected.
 * Positive is surplus, negative is shortage, zero is a match.
 * Blank counted returns no difference.
 */
const cashCountVariance = (expected, counted) => {
  const expectedH = toHalalas(expected);
  if (isBlankCount(counted)) {
    return {
      expected: fromHalalas(expectedH),
      counted: null,
      difference: null,
    };
  }
  const countedH = toHalalas(counted);
  return {
    expected: fromHalalas(expectedH),
    counted: fromHalalas(countedH),
    difference: fromHalalas(countedH - expectedH),
  };
};

module.exports = { isBlankCount, cashCountVariance };
