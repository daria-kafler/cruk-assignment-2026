import { describe, expect, test } from 'vitest';
import { validateCreateDonation } from '../../src/domain/validation';

describe('validateCreateDonation', () => {
  test('accepts a valid donation payload', () => {
    // GIVEN
    const payload = {
      userId: 'user-123',
      amount: 25.5,
    };

    // WHEN
    const result = validateCreateDonation(payload);

    // THEN
    expect(result).toEqual({
      success: true,
      data: {
        userId: 'user-123',
        amount: 25.5,
      },
    });
  });

  test('trims whitespace on userId and accepts optional donationId', () => {
    // GIVEN
    const payload = {
      userId: '  user-123  ',
      amount: 10,
      donationId: 'don-001',
    };

    // WHEN
    const result = validateCreateDonation(payload);

    // THEN
    expect(result).toEqual({
      success: true,
      data: {
        userId: 'user-123',
        amount: 10,
        donationId: 'don-001',
      },
    });
  });

  test('rejects missing or blank userId', () => {
    // GIVEN
    const payload = {
      userId: '   ',
      amount: 20,
    };

    // WHEN
    const result = validateCreateDonation(payload);

    // THEN
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.some((e) => e.field === 'userId')).toBe(true);
    }
  });

  test('rejects zero, negative, or non-finite amounts', () => {
    // GIVEN
    const invalidAmounts = [0, -10, Number.NaN, Number.POSITIVE_INFINITY];

    for (const amount of invalidAmounts) {
      // WHEN
      const result = validateCreateDonation({ userId: 'user-123', amount });

      // THEN
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors.some((e) => e.field === 'amount')).toBe(true);
      }
    }
  });

  test('rejects blank donationId when provided', () => {
    // GIVEN
    const payload = {
      userId: 'user-123',
      amount: 15,
      donationId: '   ',
    };

    // WHEN
    const result = validateCreateDonation(payload);

    // THEN
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.some((e) => e.field === 'donationId')).toBe(true);
    }
  });

  test('rejects non-object payloads', () => {
    // GIVEN
    const invalidPayloads = [null, undefined, 'not-an-object', 42];

    for (const payload of invalidPayloads) {
      // WHEN
      const result = validateCreateDonation(payload);

      // THEN
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors.length).toBeGreaterThan(0);
      }
    }
  });
});
