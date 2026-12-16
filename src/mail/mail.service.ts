import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';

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

  async sendEmailVerification(email: string, token: string, firstName: string) {
    const appUrl = this.configService.get<string>('app.url');
    const verificationLink = `${appUrl}/api/auth/verify-email?token=${token}`;
    console.log('verificationLink', verificationLink);

    const mailOptions = {
      from: this.configService.get<string>('smtp.from'),
      to: email,
      subject: 'Verify Your Email Address',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #333;">Welcome ${firstName}!</h2>
          <p>Thank you for registering with us. Please verify your email address by clicking the link below:</p>
          <a href="${verificationLink}" style="background-color: #007bff; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; display: inline-block;">Verify Email</a>
          <p>If the button doesn't work, you can copy and paste this link into your browser:</p>
          <p style="word-break: break-all; color: #666;">${verificationLink}</p>
          <p>This link will expire in 24 hours.</p>
          <p>If you didn't create an account, please ignore this email.</p>
        </div>
      `,
    };

    try {
      await this.transporter.sendMail(mailOptions);
      this.logger.log(`Email verification sent to ${email}`);
    } catch (error) {
      this.logger.error(
        `Failed to send email verification to ${email}:`,
        error,
      );
      throw error;
    }
  }

  async sendPasswordReset(email: string, token: string, firstName: string) {
    const appUrl = this.configService.get<string>('app.url');
    const resetLink = `${appUrl}/api/auth/reset-password?token=${token}`;

    const mailOptions = {
      from: this.configService.get<string>('smtp.from'),
      to: email,
      subject: 'Reset Your Password',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #333;">Password Reset Request</h2>
          <p>Hello ${firstName},</p>
          <p>You requested to reset your password. Click the link below to reset it:</p>
          <a href="${resetLink}" style="background-color: #dc3545; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; display: inline-block;">Reset Password</a>
          <p>If the button doesn't work, you can copy and paste this link into your browser:</p>
          <p style="word-break: break-all; color: #666;">${resetLink}</p>
          <p>This link will expire in 1 hour.</p>
          <p>If you didn't request this password reset, please ignore this email.</p>
        </div>
      `,
    };

    try {
      await this.transporter.sendMail(mailOptions);
      this.logger.log(`Password reset email sent to ${email}`);
    } catch (error) {
      this.logger.error(
        `Failed to send password reset email to ${email}:`,
        error,
      );
      throw error;
    }
  }

  async sendPasswordChanged(email: string, firstName: string) {
    const mailOptions = {
      from: this.configService.get<string>('smtp.from'),
      to: email,
      subject: 'Password Changed Successfully',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #333;">Password Changed</h2>
          <p>Hello ${firstName},</p>
          <p>Your password has been successfully changed.</p>
          <p>If you didn't make this change, please contact our support team immediately.</p>
        </div>
      `,
    };

    try {
      await this.transporter.sendMail(mailOptions);
      this.logger.log(`Password changed notification sent to ${email}`);
    } catch (error) {
      this.logger.error(
        `Failed to send password changed notification to ${email}:`,
        error,
      );
      throw error;
    }
  }

  async sendTenantAccountCreatedByLandlord(params: {
    email: string;
    tenantFirstName: string;
    landlordName: string;
    setupToken: string;
  }) {
    const { email, tenantFirstName, landlordName, setupToken } = params;
    const frontendUrl =
      this.configService.get<string>('app.frontendUrl') ||
      this.configService.get<string>('app.url');
    const setupLink = `${frontendUrl}/reset-password?token=${setupToken}`;

    const mailOptions = {
      from: this.configService.get<string>('smtp.from'),
      to: email,
      subject: 'Your tenant account was created',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #333;">Hello ${tenantFirstName},</h2>
          <p>Your tenant account has been created by ${landlordName}.</p>
          <p>A temporary password was generated for your account.</p>
          <p>You can use the optional link below to set up your account now:</p>
          <a href="${setupLink}" style="background-color: #0f766e; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; display: inline-block;">Set up tenant account</a>
          <p style="margin-top: 16px;">If the button does not work, copy and paste this link into your browser:</p>
          <p style="word-break: break-all; color: #666;">${setupLink}</p>
          <p>This setup link will expire in 24 hours.</p>
        </div>
      `,
    };

    try {
      await this.transporter.sendMail(mailOptions);
      this.logger.log(`Tenant setup email sent to ${email}`);
    } catch (error) {
      this.logger.error(
        `Failed to send tenant setup email to ${email}:`,
        error,
      );
      throw error;
    }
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

    const frontendUrl =
      this.configService.get<string>('app.frontendUrl') ||
      this.configService.get<string>('app.url');
    const setupLink = `${frontendUrl}/reset-password?token=${setupToken}`;

    const mailOptions = {
      from: this.configService.get<string>('smtp.from'),
      to: email,
      subject: `You're invited to join ${propertyGroupName}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #333;">Hello ${invitedFirstName},</h2>
          <p>${invitedByName} invited you to join <strong>${propertyGroupName}</strong> as <strong>${roleCode}</strong>.</p>
          <p>Your account has been created. Set your password using the link below:</p>
          <a href="${setupLink}" style="background-color: #1d4ed8; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; display: inline-block;">Set account password</a>
          <p style="margin-top: 16px;">If the button does not work, copy and paste this link into your browser:</p>
          <p style="word-break: break-all; color: #666;">${setupLink}</p>
          <p>This setup link will expire in 24 hours.</p>
        </div>
      `,
    };

    try {
      await this.transporter.sendMail(mailOptions);
      this.logger.log(`Property-group invite email sent to ${email}`);
    } catch (error) {
      this.logger.error(
        `Failed to send property-group invite email to ${email}:`,
        error,
      );
      throw error;
    }
  }

  async sendPropertyGroupOwnerInvite(params: {
    email: string;
    ownerFirstName: string;
    propertyGroupName?: string;
    setupToken: string;
  }) {
    const { email, ownerFirstName, propertyGroupName, setupToken } = params;
    const frontendUrl =
      this.configService.get<string>('app.frontendUrl') ||
      this.configService.get<string>('app.url');
    const setupLink = `${frontendUrl}/reset-password?token=${setupToken}`;

    try {
      await this.transporter.sendMail({
        from: this.configService.get<string>('smtp.from'),
        to: email,
        subject: propertyGroupName
          ? `Complete your account for ${propertyGroupName}`
          : 'Complete your RentHub account',
        html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #333;">Welcome ${ownerFirstName}!</h2>
          <p>An account has been created for you on RentHub${propertyGroupName ? ` for <strong>${propertyGroupName}</strong>` : ''}.</p>
          <p>Complete your account by setting a password:</p>
          <a href="${setupLink}" style="background-color: #0f766e; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; display: inline-block;">Set your password</a>
          <p style="margin-top: 16px;">If the button does not work, copy and paste this link into your browser:</p>
          <p style="word-break: break-all; color: #666;">${setupLink}</p>
          <p>This link will expire in 3 days. If it expires, use "Forgot password" on the sign-in page.</p>
        </div>
      `,
      });
      this.logger.log(`Property-group owner invite sent to ${email}`);
    } catch (error) {
      this.logger.error(`Failed to send owner invite to ${email}:`, error);
      throw error;
    }
  }
}
