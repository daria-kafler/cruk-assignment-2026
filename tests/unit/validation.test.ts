import { describe, expect, test } from 'vitest';
import { validateCreateDonation } from '../../src/models/validation';

describe('validateCreateDonation', () => {
  test('accepts a valid donation payload', () => {
    // GIVEN
    const validPayload = {
      userId: 'user-123',
      amount: 25.5,
    };

    // WHEN
    const validation = validateCreateDonation(validPayload);

    // THEN
    expect(validation).toEqual({
      success: true,
      data: {
        userId: 'user-123',
        amount: 25.5,
      },
    });
  });

  test('trims whitespace on userId and accepts optional donationId', () => {
    // GIVEN
    const payloadWithWhitespace = {
      userId: '  user-123  ',
      amount: 10,
      donationId: 'don-001',
    };

    // WHEN
    const validation = validateCreateDonation(payloadWithWhitespace);

    // THEN
    expect(validation).toEqual({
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
    const payloadWithBlankUser = {
      userId: '   ',
      amount: 20,
    };

    // WHEN
    const validation = validateCreateDonation(payloadWithBlankUser);

    // THEN
    expect(validation.success).toBe(false);
    if (!validation.success) {
      expect(validation.errors.some((e) => e.field === 'userId')).toBe(true);
    }
  });

  test('rejects zero, negative, or non-finite amounts', () => {
    // GIVEN
    const invalidAmounts = [0, -10, Number.NaN, Number.POSITIVE_INFINITY];

    for (const badAmount of invalidAmounts) {
      // WHEN
      const validation = validateCreateDonation({ userId: 'user-123', amount: badAmount });

      // THEN
      expect(validation.success).toBe(false);
      if (!validation.success) {
        expect(validation.errors.some((e) => e.field === 'amount')).toBe(true);
      }
    }
  });

  test('rejects blank donationId when provided', () => {
    // GIVEN
    const payloadWithBlankDonationId = {
      userId: 'user-123',
      amount: 15,
      donationId: '   ',
    };

    // WHEN
    const validation = validateCreateDonation(payloadWithBlankDonationId);

    // THEN
    expect(validation.success).toBe(false);
    if (!validation.success) {
      expect(validation.errors.some((e) => e.field === 'donationId')).toBe(true);
    }
  });

  test('rejects non-object payloads', () => {
    // GIVEN
    const nonObjectPayloads = [null, undefined, 'not-an-object', 42];

    for (const badPayload of nonObjectPayloads) {
      // WHEN
      const validation = validateCreateDonation(badPayload);

      // THEN
      expect(validation.success).toBe(false);
      if (!validation.success) {
        expect(validation.errors.length).toBeGreaterThan(0);
      }
    }
  });
});
