import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { RecruitmentNodejsTestStack } from '../lib/recruitment-nodejs-test-stack';

describe('RecruitmentNodejsTestStack', () => {
  test('synthesises an empty stack cleanly', () => {
    const app = new cdk.App();
    const stack = new RecruitmentNodejsTestStack(app, 'MyTestStack');
    const template = Template.fromStack(stack);

    expect(Object.keys(template.toJSON().Resources ?? {})).toHaveLength(0);
  });
});