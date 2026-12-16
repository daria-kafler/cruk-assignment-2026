/**
 * Core donation models and interfaces for the data-access, notification, and logging layers.
 */
export interface Donation {
  donationId: string;
  userId: string;
  amount: number;
  currency: 'GBP';
  createdAt: string;
}

export interface RecordDonationResult {
  donation: Donation;
  totalDonations: number;
  thankYouSent: boolean;
  duplicate: boolean;
}

export interface UserDonationsResult {
  userId: string;
  totalDonations: number;
  donations: Donation[];
}

export type SaveDonationResult =
  | { created: true; donation: Donation }
  | { created: false; donation: Donation };

export interface DonationRepository {
  save(donation: Donation): Promise<SaveDonationResult>;
  findByUserId(userId: string): Promise<Donation[]>;
  tryClaimMilestone(userId: string, milestone: number): Promise<boolean>;
}

export interface ThankYouNotification {
  userId: string;
  donationId: string;
  totalDonations: number;
  milestone: number;
  message: string;
}

export interface NotificationPublisher {
  publishThankYou(notification: ThankYouNotification): Promise<void>;
}

export interface ServiceLogger {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}
