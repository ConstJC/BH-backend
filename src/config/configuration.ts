export default () => ({
  port: parseInt(process.env.PORT || '3002', 10),
  database: {
    url: process.env.DATABASE_URL,
  },
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
  },
  app: {
    url: process.env.APP_URL || 'http://localhost:3002',
    frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3001',
    nodeEnv: process.env.NODE_ENV || 'development',
    // On unless PLAN_ENTITLEMENTS_ENABLED is exactly "false" (D-12).
    planEntitlementsEnabled: process.env.PLAN_ENTITLEMENTS_ENABLED !== 'false',
    // Days of reduced access after a paid period lapses unpaid (default 3).
    planGraceDays: parseInt(process.env.PLAN_GRACE_DAYS || '3', 10),
  },
  smtp: {
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.SMTP_FROM,
  },
  throttle: {
    ttl: parseInt(process.env.THROTTLE_TTL || '60', 10),
    limit: parseInt(process.env.THROTTLE_LIMIT || '10', 10),
  },
});
