import { PublishCommand } from '@aws-sdk/client-sns';
import { describe, expect, test, vi } from 'vitest';
import type { ThankYouNotification } from '../../src/models/donation';
import {
  type SnsCommandSender,
  SnsNotificationPublisher,
} from '../../src/notifications/sns-notification-publisher';

describe('SnsNotificationPublisher', () => {
  test('publishes a structured JSON thank-you message with attributes to the SNS topic', async () => {
    // GIVEN
    const send = vi.fn().mockResolvedValueOnce({ MessageId: 'msg-123' });
    const topicArn = 'arn:aws:sns:eu-west-2:123456789012:thank-you-topic';
    const publisher = new SnsNotificationPublisher(
      topicArn,
      { send } as unknown as SnsCommandSender,
    );
    const thankYouPayload: ThankYouNotification = {
      userId: 'user-1',
      donationId: 'don-2',
      totalDonations: 2,
      milestone: 2,
      message: 'Thank you for making 2 donations to Cancer Research UK!',
    };

    // WHEN
    await publisher.publishThankYou(thankYouPayload);

    // THEN
    expect(send).toHaveBeenCalledTimes(1);
    const publishCommand = send.mock.calls[0][0] as PublishCommand;
    expect(publishCommand).toBeInstanceOf(PublishCommand);
    expect(publishCommand.input).toEqual({
      TopicArn: topicArn,
      Subject: 'Thank you for supporting Cancer Research UK!',
      Message: JSON.stringify(thankYouPayload),
      MessageAttributes: {
        eventType: {
          DataType: 'String',
          StringValue: 'DONATION_MILESTONE_THANK_YOU',
        },
        userId: {
          DataType: 'String',
          StringValue: 'user-1',
        },
        milestone: {
          DataType: 'Number',
          StringValue: '2',
        },
      },
    });
  });
});
