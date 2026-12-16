import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, test } from 'vitest';
import { RecruitmentNodejsTestStack } from '../lib/recruitment-nodejs-test-stack';

describe('RecruitmentNodejsTestStack', () => {
  let defaultTemplate: Template;

  beforeAll(() => {
    const app = new cdk.App();
    const stack = new RecruitmentNodejsTestStack(app, 'TestDonationsStack');
    defaultTemplate = Template.fromStack(stack);
  });

  test('creates a pay-per-request DynamoDB table with PartitionKey and SortKey', () => {
    // GIVEN / WHEN: default stack synthesised in beforeAll

    // THEN
    defaultTemplate.hasResourceProperties('AWS::DynamoDB::Table', {
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: [
        { AttributeName: 'PartitionKey', KeyType: 'HASH' },
        { AttributeName: 'SortKey', KeyType: 'RANGE' },
      ],
    });
  });

  test('creates an SNS topic without subscriptions by default', () => {
    // GIVEN / WHEN: default stack synthesised in beforeAll

    // THEN
    defaultTemplate.resourceCountIs('AWS::SNS::Topic', 1);
    defaultTemplate.resourceCountIs('AWS::SNS::Subscription', 0);
  });

  test('adds an SNS email subscription when notificationEmail context is provided', () => {
    // GIVEN
    const appWithEmail = new cdk.App({
      context: { notificationEmail: 'donor-alerts@example.com' },
    });

    // WHEN
    const stack = new RecruitmentNodejsTestStack(appWithEmail, 'TestDonationsStackWithEmail');
    const templateWithEmail = Template.fromStack(stack);

    // THEN
    templateWithEmail.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'donor-alerts@example.com',
    });
  });

  test('creates two Node.js 26 ARM64 Lambda functions with X-Ray tracing', () => {
    // GIVEN / WHEN: default stack synthesised in beforeAll

    // THEN
    defaultTemplate.resourceCountIs('AWS::Lambda::Function', 2);
    defaultTemplate.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs26.x',
      Architectures: ['arm64'],
      TracingConfig: { Mode: 'Active' },
      Environment: {
        Variables: Match.objectLike({
          DONATIONS_TABLE_NAME: Match.anyValue(),
          THANK_YOU_TOPIC_ARN: Match.anyValue(),
        }),
      },
    });
  });

  test('exposes POST /donations and GET /users/{userId}/donations via API Gateway', () => {
    // GIVEN / WHEN: default stack synthesised in beforeAll

    // THEN
    defaultTemplate.hasResourceProperties('AWS::ApiGateway::RestApi', {
      Name: 'CRUK Donation Service API',
    });
    defaultTemplate.hasResourceProperties('AWS::ApiGateway::Method', {
      HttpMethod: 'POST',
    });
    defaultTemplate.hasResourceProperties('AWS::ApiGateway::Method', {
      HttpMethod: 'GET',
    });
    defaultTemplate.hasResourceProperties('AWS::ApiGateway::Stage', {
      StageName: 'v1',
      TracingEnabled: true,
    });
  });

  test('creates a CloudWatch error alarm and exports stack outputs', () => {
    // GIVEN / WHEN: default stack synthesised in beforeAll

    // THEN
    defaultTemplate.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'Errors',
      Threshold: 1,
    });
    defaultTemplate.hasOutput('ApiUrl', {});
    defaultTemplate.hasOutput('DonationsTableName', {});
    defaultTemplate.hasOutput('ThankYouTopicArn', {});
  });
});
