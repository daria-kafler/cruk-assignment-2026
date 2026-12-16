/**
 * Amazon SNS notification publisher that sends structured JSON thank-you events
 * with filterable message attributes when a donor hits a milestone.
 */
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import type {
  NotificationPublisher,
  ThankYouNotification,
} from '../models/donation';

export type SnsCommandSender = Pick<SNSClient, 'send'>;

export class SnsNotificationPublisher implements NotificationPublisher {
  private readonly topicArn: string;
  private readonly client: SnsCommandSender;

  constructor(topicArn: string, client?: SnsCommandSender) {
    this.topicArn = topicArn;
    this.client = client ?? new SNSClient({});
  }

  async publishThankYou(notification: ThankYouNotification): Promise<void> {
    await this.client.send(
      new PublishCommand({
        TopicArn: this.topicArn,
        Subject: 'Thank you for supporting Cancer Research UK!',
        Message: JSON.stringify(notification),
        MessageAttributes: {
          eventType: {
            DataType: 'String',
            StringValue: 'DONATION_MILESTONE_THANK_YOU',
          },
          userId: {
            DataType: 'String',
            StringValue: notification.userId,
          },
          milestone: {
            DataType: 'Number',
            StringValue: String(notification.milestone),
          },
        },
      }),
    );
  }
}
