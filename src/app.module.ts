import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { OrgScopeMiddleware } from './common/scope/org-scope.middleware';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { MailModule } from './mail/mail.module';
import { AccessControlModule } from './access-control/access-control.module';
import { AdminSettingsModule } from './admin-settings/admin-settings.module';
import { PropertyGroupsModule } from './property-groups/property-groups.module';
import { PropertiesModule } from './properties/properties.module';
import { TenantsModule } from './tenants/tenants.module';
import { LeasesModule } from './leases/leases.module';
import { UtilitiesModule } from './utilities/utilities.module';
import { BillingModule } from './billing/billing.module';
import { DepositsModule } from './deposits/deposits.module';
import { PaymentsModule } from './payments/payments.module';
import { MeModule } from './me/me.module';
import { AdminModule } from './admin/admin.module';
import { AddonsModule } from './addons/addons.module';
import configuration from './config/configuration';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      envFilePath: '.env',
    }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 10,
      },
    ]),
    PrismaModule,
    AuthModule,
    UsersModule,
    MailModule,
    // AccessControlModule was built but never imported, so the entitlement
    // catalog it serves was unreachable.
    AccessControlModule,
    // Settings > Roles / Menus. Registered only now that every route is
    // implemented — Gate 1 forbids shipping a route that answers 501.
    AdminSettingsModule,
    PropertyGroupsModule,
    PropertiesModule,
    TenantsModule,
    LeasesModule,
    BillingModule,
    UtilitiesModule,
    DepositsModule,
    PaymentsModule,
    // The tenant portal API. v2.1 sent tenants to a route that was never
    // built; /me is what makes /portal a real post-login destination.
    MeModule,
    AdminModule,
    // The add-on catalog, org-facing and platform-facing. Both halves of the
    // spec's six endpoints were missing entirely, which is why the admin
    // add-ons screen had nothing to call.
    AddonsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule implements NestModule {
  /**
   * Opens the per-request organization scope holder for every route.
   *
   * It must wrap the whole request, not just the guarded part: OrgScopeGuard
   * fills the scope in, and every query after that — in the handler and in
   * anything it awaits — reads it back through AsyncLocalStorage. Without the
   * middleware the guard has nowhere to record the scope and scoped queries
   * throw.
   */
  configure(consumer: MiddlewareConsumer) {
    // '*splat' rather than '*': Express 5 dropped the bare wildcard, so
    // forRoutes('*') silently matches nothing and the middleware never runs.
    consumer.apply(OrgScopeMiddleware).forRoutes('*splat');
  }
}
