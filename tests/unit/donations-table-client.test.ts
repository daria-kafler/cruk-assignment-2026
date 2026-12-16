import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Donation } from '../../src/models/donation';
import {
  DonationsTableClient,
  type DynamoDbCommandSender,
} from '../../src/db/donations-table-client';

describe('DonationsTableClient', () => {
  let send: ReturnType<typeof vi.fn>;
  let tableClient: DonationsTableClient;

  beforeEach(() => {
    send = vi.fn();
    tableClient = new DonationsTableClient(
      'DonationsTable',
      { send } as unknown as DynamoDbCommandSender,
    );
  });

  test('saves a new donation and prevents overwriting an existing one', async () => {
    // GIVEN
    const newDonation: Donation = {
      donationId: 'don-1',
      userId: 'user-1',
      amount: 25,
      currency: 'GBP',
      createdAt: '2026-12-16T12:00:00.000Z',
    };
    send.mockResolvedValueOnce({});

    // WHEN
    const saveOutcome = await tableClient.save(newDonation);

    // THEN
    expect(saveOutcome).toEqual({ created: true, donation: newDonation });
    expect(send).toHaveBeenCalledTimes(1);
    const sentCommand = send.mock.calls[0][0] as PutCommand;
    expect(sentCommand).toBeInstanceOf(PutCommand);
    expect(sentCommand.input).toMatchObject({
      TableName: 'DonationsTable',
      ConditionExpression:
        'attribute_not_exists(PartitionKey) AND attribute_not_exists(SortKey)',
      Item: {
        PartitionKey: 'USER#user-1',
        SortKey: 'DONATION#don-1',
        entityType: 'DONATION',
        ...newDonation,
      },
    });
  });

  test('returns the original donation when saving a duplicate donationId', async () => {
    // GIVEN
    const existingDonation: Donation = {
      donationId: 'don-1',
      userId: 'user-1',
      amount: 25,
      currency: 'GBP',
      createdAt: '2026-12-16T12:00:00.000Z',
    };
    const conditionalError = Object.assign(new Error('Item already exists'), {
      name: 'ConditionalCheckFailedException',
    });
    send.mockRejectedValueOnce(conditionalError);
    send.mockResolvedValueOnce({
      Item: {
        PartitionKey: 'USER#user-1',
        SortKey: 'DONATION#don-1',
        entityType: 'DONATION',
        ...existingDonation,
      },
    });

    // WHEN
    const duplicateSaveOutcome = await tableClient.save({
      ...existingDonation,
      createdAt: '2026-12-16T12:05:00.000Z',
    });

    // THEN
    expect(duplicateSaveOutcome).toEqual({ created: false, donation: existingDonation });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toBeInstanceOf(GetCommand);
  });

  test('fetches up-to-date donations for a user immediately after writes', async () => {
    // GIVEN
    send.mockResolvedValueOnce({
      Items: [
        {
          PartitionKey: 'USER#user-1',
          SortKey: 'DONATION#don-1',
          entityType: 'DONATION',
          donationId: 'don-1',
          userId: 'user-1',
          amount: 10,
          currency: 'GBP',
          createdAt: '2026-12-16T10:00:00.000Z',
        },
      ],
    });

    // WHEN
    const userDonations = await tableClient.findByUserId('user-1');

    // THEN
    expect(userDonations).toEqual([
      {
        donationId: 'don-1',
        userId: 'user-1',
        amount: 10,
        currency: 'GBP',
        createdAt: '2026-12-16T10:00:00.000Z',
      },
    ]);
    const sentQuery = send.mock.calls[0][0] as QueryCommand;
    expect(sentQuery).toBeInstanceOf(QueryCommand);
    // ConsistentRead prevents DynamoDB from returning stale replica data right after a write
    expect(sentQuery.input.ConsistentRead).toBe(true);
    expect(sentQuery.input.ExpressionAttributeValues).toEqual({
      ':partitionKey': 'USER#user-1',
      ':sortKeyPrefix': 'DONATION#',
    });
  });

  test('collects all donations when DynamoDB splits results across multiple pages', async () => {
    // GIVEN
    const pageOneBookmark = { PartitionKey: 'USER#user-1', SortKey: 'DONATION#don-1' };
    send.mockResolvedValueOnce({
      Items: [
        {
          PartitionKey: 'USER#user-1',
          SortKey: 'DONATION#don-1',
          entityType: 'DONATION',
          donationId: 'don-1',
          userId: 'user-1',
          amount: 10,
          currency: 'GBP',
          createdAt: '2026-12-16T10:00:00.000Z',
        },
      ],
      LastEvaluatedKey: pageOneBookmark,
    });
    send.mockResolvedValueOnce({
      Items: [
        {
          PartitionKey: 'USER#user-1',
          SortKey: 'DONATION#don-2',
          entityType: 'DONATION',
          donationId: 'don-2',
          userId: 'user-1',
          amount: 20,
          currency: 'GBP',
          createdAt: '2026-12-16T11:00:00.000Z',
        },
      ],
    });

    // WHEN
    const allUserDonations = await tableClient.findByUserId('user-1');

    // THEN
    expect(allUserDonations.map((d) => d.donationId)).toEqual(['don-1', 'don-2']);
    expect(send).toHaveBeenCalledTimes(2);
    const secondPageQuery = send.mock.calls[1][0] as QueryCommand;
    expect(secondPageQuery.input.ExclusiveStartKey).toEqual(pageOneBookmark);
  });

  test('claims a milestone once and rejects duplicate claims', async () => {
    // GIVEN
    const conditionalError = Object.assign(new Error('Milestone already claimed'), {
      name: 'ConditionalCheckFailedException',
    });
    send.mockResolvedValueOnce({});
    send.mockRejectedValueOnce(conditionalError);

    // WHEN
    const firstClaim = await tableClient.tryClaimMilestone('user-1', 2);
    const secondClaim = await tableClient.tryClaimMilestone('user-1', 2);

    // THEN
    expect(firstClaim).toBe(true);
    expect(secondClaim).toBe(false);
    const claimCommand = send.mock.calls[0][0] as PutCommand;
    expect(claimCommand.input).toMatchObject({
      TableName: 'DonationsTable',
      ConditionExpression:
        'attribute_not_exists(PartitionKey) AND attribute_not_exists(SortKey)',
      Item: {
        PartitionKey: 'USER#user-1',
        SortKey: 'MILESTONE#2',
        entityType: 'MILESTONE',
        milestone: 2,
      },
    });
  });

  test('re-throws unexpected DynamoDB errors', async () => {
    // GIVEN
    send.mockRejectedValueOnce(new Error('ProvisionedThroughputExceededException'));

    // WHEN / THEN
    await expect(tableClient.tryClaimMilestone('user-1', 2)).rejects.toThrow(
      'ProvisionedThroughputExceededException',
    );
  });
});
