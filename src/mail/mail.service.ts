import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import { renderEmail, type EmailContent } from './email-template';

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: nodemailer.Transporter;

  constructor(private configService: ConfigService) {
    const smtpHost = this.configService.get<string>('smtp.host');
    const smtpPort = this.configService.get<number>('smtp.port');
    const smtpUser = this.configService.get<string>('smtp.user');
    const smtpPass = this.configService.get<string>('smtp.pass');

    const transporterConfig: SMTPTransport.Options = {
      host: smtpHost,
      port: smtpPort,
      secure: false,
      // Disable TLS certificate validation for Maildev (development only)
      // This is safe for local development with Maildev
      tls: {
        rejectUnauthorized: false,
      },
    };

    // Only add authentication if both user and pass are provided and non-empty
    // This allows Maildev to work without credentials
    // Trim strings to handle empty strings from .env file (e.g., SMTP_USER="")
    const hasAuth = smtpUser?.trim() && smtpPass?.trim();
    if (hasAuth) {
      transporterConfig.auth = {
        user: smtpUser!.trim(),
        pass: smtpPass!.trim(),
      };
      this.logger.log(
        `SMTP authentication enabled for ${smtpHost}:${smtpPort}`,
      );
    } else {
      this.logger.log(
        `SMTP authentication disabled (connecting to ${smtpHost}:${smtpPort})`,
      );
    }

    this.transporter = nodemailer.createTransport(transporterConfig);
  }

  /** Renders the shared layout and sends it. Every email goes through here. */
  private async deliver(
    to: string,
    subject: string,
    content: EmailContent,
    label: string,
  ) {
    const { html, text } = renderEmail({ ...content, logoUrl: this.logoUrl() });
    try {
      await this.transporter.sendMail({
        from: this.fromAddress(),
        to,
        subject,
        html,
        text,
      });
      this.logger.log(`${label} sent to ${to}`);
    } catch (error) {
      this.logger.error(`Failed to send ${label} to ${to}:`, error);
      throw error;
    }
  }

  /** Shows "BHouse" as the sender name unless a display name is already set. */
  private fromAddress() {
    const from = this.configService.get<string>('smtp.from')?.trim() ?? '';
    return from && !from.includes('<') ? `"BHouse" <${from}>` : from;
  }

  /** Public URL of the logo served by the frontend, or undefined if unknown. */
  private logoUrl() {
    const base = (
      this.configService.get<string>('app.frontendUrl') ||
      this.configService.get<string>('app.url') ||
      ''
    ).replace(/\/$/, '');
    return /^https?:\/\//.test(base)
      ? `${base}/brand/logo-mark.png`
      : undefined;
  }

  private setupLink(token: string) {
    const frontendUrl =
      this.configService.get<string>('app.frontendUrl') ||
      this.configService.get<string>('app.url');
    return `${frontendUrl}/reset-password?token=${token}`;
  }

  async sendEmailVerification(email: string, token: string, firstName: string) {
    const appUrl = this.configService.get<string>('app.url');
    await this.deliver(
      email,
      'Verify your email address',
      {
        preheader: 'Confirm your email to finish creating your account.',
        heading: `Welcome, ${firstName}!`,
        paragraphs: [
          'Thanks for signing up. Please confirm your email address to finish creating your account.',
        ],
        button: {
          label: 'Verify my email',
          url: `${appUrl}/api/auth/verify-email?token=${token}`,
        },
        note: "This link expires in 24 hours. If you didn't create an account, you can ignore this email.",
      },
      'Email verification',
    );
  }

  async sendPasswordReset(email: string, token: string, firstName: string) {
    const appUrl = this.configService.get<string>('app.url');
    await this.deliver(
      email,
      'Reset your password',
      {
        preheader: 'Use this link to choose a new password.',
        heading: 'Reset your password',
        paragraphs: [
          `Hello ${firstName},`,
          'We received a request to reset your password. Use the button below to choose a new one.',
        ],
        button: {
          label: 'Reset password',
          url: `${appUrl}/api/auth/reset-password?token=${token}`,
        },
        note: "This link expires in 1 hour. If you didn't ask for this, you can ignore this email and your password will stay the same.",
        tone: 'danger',
      },
      'Password reset email',
    );
  }

  async sendPasswordChanged(email: string, firstName: string) {
    await this.deliver(
      email,
      'Your password was changed',
      {
        preheader: 'Your password was just changed.',
        heading: 'Your password was changed',
        paragraphs: [
          `Hello ${firstName},`,
          'This is a confirmation that the password on your account was just changed.',
          "If you didn't make this change, please contact support right away.",
        ],
      },
      'Password changed notification',
    );
  }

  async sendTenantAccountCreatedByLandlord(params: {
    email: string;
    tenantFirstName: string;
    landlordName: string;
    setupToken: string;
  }) {
    const { email, tenantFirstName, landlordName, setupToken } = params;
    await this.deliver(
      email,
      'Your tenant account is ready',
      {
        preheader: `${landlordName} created an account for you.`,
        heading: 'Your tenant account is ready',
        paragraphs: [
          `Hello ${tenantFirstName},`,
          `${landlordName} created a tenant account for you. Set your own password to finish setting it up.`,
        ],
        button: { label: 'Set up my account', url: this.setupLink(setupToken) },
        note: 'This link expires in 24 hours. If it has expired, use "Forgot password" on the sign-in page.',
      },
      'Tenant setup email',
    );
  }

  async sendPropertyGroupMemberInvite(params: {
    email: string;
    invitedFirstName: string;
    invitedByName: string;
    propertyGroupName: string;
    roleCode: string;
    setupToken: string;
  }) {
    const {
      email,
      invitedFirstName,
      invitedByName,
      propertyGroupName,
      roleCode,
      setupToken,
    } = params;
    await this.deliver(
      email,
      `You're invited to join ${propertyGroupName}`,
      {
        preheader: `${invitedByName} invited you to join ${propertyGroupName}.`,
        heading: `Join ${propertyGroupName}`,
        paragraphs: [
          `Hello ${invitedFirstName},`,
          `${invitedByName} invited you to join their team. Your account is ready. Set your password to get started.`,
        ],
        details: [
          { label: 'Property group', value: propertyGroupName },
          { label: 'Your role', value: roleCode },
        ],
        button: { label: 'Set my password', url: this.setupLink(setupToken) },
        note: 'This link expires in 24 hours. If it has expired, use "Forgot password" on the sign-in page.',
      },
      'Property-group invite email',
    );
  }

  async sendPropertyGroupOwnerInvite(params: {
    email: string;
    ownerFirstName: string;
    propertyGroupName?: string;
    setupToken: string;
  }) {
    const { email, ownerFirstName, propertyGroupName, setupToken } = params;
    await this.deliver(
      email,
      propertyGroupName
        ? `Complete your account for ${propertyGroupName}`
        : 'Complete your BHouse account',
      {
        preheader: 'Your account is ready. Set a password to finish setup.',
        heading: `Welcome, ${ownerFirstName}!`,
        paragraphs: [
          'An account has been created for you on BHouse. Set your password to complete it.',
        ],
        details: propertyGroupName
          ? [{ label: 'Property group', value: propertyGroupName }]
          : undefined,
        button: {
          label: 'Complete my account',
          url: this.setupLink(setupToken),
        },
        note: 'This link expires in 3 days. If it has expired, use "Forgot password" on the sign-in page.',
      },
      'Account setup invite',
    );
  }

  async sendPlanRequest(params: {
    email: string;
    groupName: string;
    requesterName: string;
    requesterEmail: string;
    planName: string;
    message?: string;
  }) {
    const {
      email,
      groupName,
      requesterName,
      requesterEmail,
      planName,
      message,
    } = params;
    const frontendUrl =
      this.configService.get<string>('app.frontendUrl') ||
      this.configService.get<string>('app.url');
    await this.deliver(
      email,
      `Plan request: ${groupName} wants ${planName}`,
      {
        preheader: `${requesterName} asked for the ${planName} plan.`,
        heading: 'A landlord asked for a plan',
        paragraphs: [
          `${requesterName} (${requesterEmail}) asked to put ${groupName} on the ${planName} plan.`,
          ...(message ? [`Their message: ${message}`] : []),
          'Open Admin > Subscriptions and use "Add subscription" to apply it.',
        ],
        details: [
          { label: 'Property group', value: groupName },
          { label: 'Requested plan', value: planName },
        ],
        button: {
          label: 'Open subscriptions',
          url: `${frontendUrl}/dashboard/subscriptions`,
        },
      },
      'Plan request email',
    );
  }
}
