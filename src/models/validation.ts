/**
 * Runtime validation for incoming GBP donation creation requests.
 */
import { z } from 'zod';

const createDonationSchema = z.object({
  userId: z.string().trim().min(1, 'userId must not be empty'),
  amount: z.number().finite().positive('amount must be greater than 0'),
  donationId: z.string().trim().min(1, 'donationId must not be empty').optional(),
});

export type CreateDonationInput = z.infer<typeof createDonationSchema>;

export interface ValidationErrorDetail {
  field: string;
  message: string;
}

export type ValidationResult<T> =
  | { success: true; data: T }
  | { success: false; errors: ValidationErrorDetail[] };

export function validateCreateDonation(
  input: unknown,
): ValidationResult<CreateDonationInput> {
  const result = createDonationSchema.safeParse(input);

  if (!result.success) {
    return {
      success: false,
      errors: result.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      })),
    };
  }

  return {
    success: true,
    data: result.data,
  };
}
