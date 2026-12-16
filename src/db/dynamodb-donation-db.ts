/**
 * DynamoDB data-access implementation for storing donations, querying user history,
 * and atomically claiming once-only donation milestones.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import type {
  Donation,
  DonationRepository,
  SaveDonationResult,
} from '../models/donation';

interface DonationItem extends Donation {
  PartitionKey: string;
  SortKey: string;
  entityType: 'DONATION';
}

export type DynamoDbCommandSender = Pick<DynamoDBDocumentClient, 'send'>;

function userPartitionKey(userId: string): string {
  return `USER#${userId}`;
}

function donationSortKey(donationId: string): string {
  return `DONATION#${donationId}`;
}

function milestoneSortKey(milestone: number): string {
  return `MILESTONE#${milestone}`;
}

function isConditionalCheckFailed(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'ConditionalCheckFailedException'
  );
}

function toDonation(item: DonationItem): Donation {
  return {
    donationId: item.donationId,
    userId: item.userId,
    amount: item.amount,
    currency: item.currency,
    createdAt: item.createdAt,
  };
}

export class DynamoDbDonationRepository implements DonationRepository {
  private readonly tableName: string;
  private readonly client: DynamoDbCommandSender;

  constructor(tableName: string, client?: DynamoDbCommandSender) {
    this.tableName = tableName;
    this.client = client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}));
  }

  async save(donation: Donation): Promise<SaveDonationResult> {
    const partitionKey = userPartitionKey(donation.userId);
    const sortKey = donationSortKey(donation.donationId);

    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PartitionKey: partitionKey,
            SortKey: sortKey,
            entityType: 'DONATION',
            ...donation,
          },
          // Prevents overwriting if this donationId was already saved (idempotency)
          ConditionExpression:
            'attribute_not_exists(PartitionKey) AND attribute_not_exists(SortKey)',
        }),
      );

      return { created: true, donation };
    } catch (error) {
      if (!isConditionalCheckFailed(error)) {
        throw error;
      }

      const existingResponse = await this.client.send(
        new GetCommand({
          TableName: this.tableName,
          Key: { PartitionKey: partitionKey, SortKey: sortKey },
          // Ensures we read the latest write immediately instead of a stale replica
          ConsistentRead: true,
        }),
      );

      const existingItem = existingResponse.Item as DonationItem | undefined;
      return {
        created: false,
        donation: existingItem ? toDonation(existingItem) : donation,
      };
    }
  }

  async findByUserId(userId: string): Promise<Donation[]> {
    const donations: Donation[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;

    do {
      const response = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression:
            'PartitionKey = :partitionKey AND begins_with(SortKey, :sortKeyPrefix)',
          ExpressionAttributeValues: {
            ':partitionKey': userPartitionKey(userId),
            ':sortKeyPrefix': 'DONATION#',
          },
          // Ensures we read the latest write immediately instead of a stale replica
          ConsistentRead: true,
          ExclusiveStartKey: exclusiveStartKey,
        }),
      );

      const items = (response.Items ?? []) as DonationItem[];
      for (const item of items) {
        donations.push(toDonation(item));
      }

      exclusiveStartKey = response.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (exclusiveStartKey);

    return donations;
  }

  async tryClaimMilestone(userId: string, milestone: number): Promise<boolean> {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PartitionKey: userPartitionKey(userId),
            SortKey: milestoneSortKey(milestone),
            entityType: 'MILESTONE',
            userId,
            milestone,
            claimedAt: new Date().toISOString(),
          },
          // Atomic check-and-insert ensures a milestone is claimed at most once under concurrency
          ConditionExpression:
            'attribute_not_exists(PartitionKey) AND attribute_not_exists(SortKey)',
        }),
      );

      return true;
    } catch (error) {
      if (isConditionalCheckFailed(error)) {
        return false;
      }
      throw error;
    }
  }
}
