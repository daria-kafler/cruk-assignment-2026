/**
 * AWS CDK v2 infrastructure stack for the CRUK donation service:
 * API Gateway, Node.js 26 Lambda functions, DynamoDB table, SNS topic,
 * structured log groups, least-privilege IAM, and a CloudWatch error alarm.
 */
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as snsSubscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import type { Construct } from 'constructs';

export class RecruitmentNodejsTestStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // On-demand DynamoDB table storing both donations and once-only milestone claims.
    // RemovalPolicy.DESTROY keeps demo teardown clean; switch to RETAIN + PITR in production.
    const donationsTable = new dynamodb.Table(this, 'DonationsTable', {
      partitionKey: { name: 'PartitionKey', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SortKey', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const thankYouTopic = new sns.Topic(this, 'ThankYouNotificationsTopic', {
      displayName: 'CRUK Donation Thank You Notifications',
    });

    // Optional email subscriber for live testing: npx cdk deploy -c notificationEmail=you@example.com
    const notificationEmail = this.node.tryGetContext('notificationEmail') as
      | string
      | undefined;
    if (notificationEmail) {
      thankYouTopic.addSubscription(
        new snsSubscriptions.EmailSubscription(notificationEmail),
      );
    }

    const recordDonationLogGroup = new logs.LogGroup(this, 'RecordDonationLogGroup', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const getUserDonationsLogGroup = new logs.LogGroup(this, 'GetUserDonationsLogGroup', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const sharedLambdaProps = {
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      tracing: lambda.Tracing.ACTIVE,
      bundling: {
        minify: true,
        sourceMap: true,
        target: 'node24',
      },
    };

    const recordDonationFunction = new NodejsFunction(this, 'RecordDonationFunction', {
      ...sharedLambdaProps,
      entry: path.join(__dirname, '..', 'src', 'handlers', 'record-donation.ts'),
      handler: 'handler',
      logGroup: recordDonationLogGroup,
      environment: {
        DONATIONS_TABLE_NAME: donationsTable.tableName,
        THANK_YOU_TOPIC_ARN: thankYouTopic.topicArn,
        LOG_LEVEL: 'INFO',
        NODE_OPTIONS: '--enable-source-maps',
      },
    });

    const getUserDonationsFunction = new NodejsFunction(
      this,
      'GetUserDonationsFunction',
      {
        ...sharedLambdaProps,
        entry: path.join(__dirname, '..', 'src', 'handlers', 'get-user-donations.ts'),
        handler: 'handler',
        logGroup: getUserDonationsLogGroup,
        environment: {
          DONATIONS_TABLE_NAME: donationsTable.tableName,
          LOG_LEVEL: 'INFO',
          NODE_OPTIONS: '--enable-source-maps',
        },
      },
    );

    // Least-privilege IAM: record handler can read/write DynamoDB and publish to SNS;
    // history handler only gets read-only DynamoDB access.
    donationsTable.grantReadWriteData(recordDonationFunction);
    thankYouTopic.grantPublish(recordDonationFunction);
    donationsTable.grantReadData(getUserDonationsFunction);

    const apiAccessLogGroup = new logs.LogGroup(this, 'DonationsApiAccessLogGroup', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const donationsApi = new apigateway.RestApi(this, 'DonationsApi', {
      restApiName: 'CRUK Donation Service API',
      description: 'Client-agnostic API for recording GBP donations and triggering thank-you milestones.',
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: ['GET', 'POST', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Idempotency-Key', 'X-Correlation-Id'],
      },
      deployOptions: {
        stageName: 'v1',
        tracingEnabled: true,
        throttlingRateLimit: 100,
        throttlingBurstLimit: 200,
        accessLogDestination: new apigateway.LogGroupLogDestination(apiAccessLogGroup),
        accessLogFormat: apigateway.AccessLogFormat.jsonWithStandardFields(),
      },
    });

    // POST /donations
    const donationsResource = donationsApi.root.addResource('donations');
    donationsResource.addMethod(
      'POST',
      new apigateway.LambdaIntegration(recordDonationFunction),
    );

    // GET /users/{userId}/donations
    const usersResource = donationsApi.root.addResource('users');
    const userIdResource = usersResource.addResource('{userId}');
    const userDonationsResource = userIdResource.addResource('donations');
    userDonationsResource.addMethod(
      'GET',
      new apigateway.LambdaIntegration(getUserDonationsFunction),
    );

    new cloudwatch.Alarm(this, 'RecordDonationErrorsAlarm', {
      alarmDescription: 'Alerts when the record-donation Lambda throws unhandled errors',
      metric: recordDonationFunction.metricErrors({
        period: cdk.Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cdk.CfnOutput(this, 'ApiUrl', {
      value: donationsApi.url,
      description: 'Base URL for the CRUK Donation Service API',
    });

    new cdk.CfnOutput(this, 'DonationsTableName', {
      value: donationsTable.tableName,
      description: 'DynamoDB table storing donations and milestone claims',
    });

    new cdk.CfnOutput(this, 'ThankYouTopicArn', {
      value: thankYouTopic.topicArn,
      description: 'SNS topic ARN where donation milestone thank-you messages are published',
    });
  }
}
