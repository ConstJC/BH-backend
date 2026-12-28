# ERD — Entity Relationship Diagram

> **Source of truth:** [`prisma/schema.prisma`](../prisma/schema.prisma) — 37 models · 32 enums · 2 read-only views · 12 migrations.
> The `schema.prisma` header comment still says "34 tables · 31 enums"; that predates the Roles/Menus tables (D-04) and is stale.
> If this file and the schema disagree, the schema wins — fix this file.
> Legacy predecessor: [`../../docs/ENTITY-DIAGRAM.md`](../../docs/ENTITY-DIAGRAM.md) (v4 + *planned* caretaker tables — see [STATUS.md](STATUS.md)).

Mermaid renders in GitHub, GitLab, and VS Code (Markdown Preview Mermaid Support).

---

## 1. Conventions on every table

| Column | Rule |
|---|---|
| `id` | `String @id @default(cuid())` — except `AuditTrail.id` (`BigInt`, autoincrement) |
| `propertyGroupId` | **Org scope key.** Present on every org-owned table. Stamped on create and AND-ed into reads/updates by the Prisma scope extension ([ARCHITECTURE.md §5](ARCHITECTURE.md)) |
| `version` | Optimistic lock. Increment on write; reject a stale write with **409** |
| `createdAt` / `updatedAt` | Standard |
| `deletedAt` | Soft delete. Hard `delete`/`deleteMany` on a soft-deletable model **throws** `HardDeleteError`. Partial unique indexes filter `deletedAt IS NULL` |
| Money | `DECIMAL(12,2)` ↔ Prisma `Decimal`. Never a JS `number`. Rates are `DECIMAL(12,4)` |
| Table names | Prisma `PascalCase` model → `snake_case` plural via `@@map` (`User` → `users`). Enums map to `*_enum` |
| Exceptions | `AuditTrail`, `SubscriptionEvent`: append-only, no `version`/`deletedAt`. `RefreshToken`, `AccessRoleMenu`, plan-join tables: no soft delete |

**Scope classes** (declared in `SCOPE_CONFIG`, [`src/prisma/prisma-scope.extension.ts`](../src/prisma/prisma-scope.extension.ts)):

| Class | Meaning | Models |
|---|---|---|
| `ROOT` | Its own `id` *is* the scope key | `PropertyGroup` |
| `STRICT` | Every row belongs to exactly one org | `PropertyGroupMember`, `PropertyMemberAccess`, `Subscription`, `SubscriptionInvoice`, `Property`, `Unit`, `UnitSlot`, `Tenant`, `Lease`, `LeaseRentSchedule`, `LeaseDocument`, `Invoice`, `InvoiceLine`, `Payment`, `PaymentAllocation`, `PaymentRefund`, `PaymentTransaction`, `DepositLedger`, `MoveOutInspection`, `UnitAddon`, `UtilityReading`, `Inquiry`, `AuditTrail`, `InvoiceBalanceView`, `UtilityReadingView` |
| `SHARED` | `propertyGroupId` nullable; `NULL` = platform-wide. Orgs *read* own + platform rows, *write* only their own | `UnitAddonCatalog`, `Notification` |
| *(global)* | Not listed → unscoped | `User`, `RefreshToken`, `UserAddress`, `OrgRole`, `SubscriptionPlan`, `SubscriptionEvent`, `FeatureMenu`, `FeaturePermission`, `SubscriptionPlanMenu`, `SubscriptionPlanPermission`, `AccessRole`, `AccessMenu`, `AccessRoleMenu`, `AccessPermission`, `AccessRolePermission`, `UserAccessRole` |

---

## 2. The two money flows (keep them apart)

```mermaid
flowchart LR
    LL["Landlord<br/>(PropertyGroup)"] -- "pays subscription" --> RH["RentHub platform"]
    TN["Tenant"] -- "pays rent + utilities" --> LL
    subgraph PB["Platform billing"]
      SP[SubscriptionPlan] --> S[Subscription] --> SI[SubscriptionInvoice]
      S --> SE[SubscriptionEvent]
    end
    subgraph RC["Rent collection"]
      L[Lease] --> I[Invoice] --> IL[InvoiceLine]
      P[Payment] --> PA[PaymentAllocation] --> I
    end
```

`Subscription*` = landlord → RentHub. `Invoice`/`Payment` = tenant → landlord. They share no tables.

---

## 3. Full relationship map

Keys only, to stay readable. Per-domain column detail is in §4.

```mermaid
erDiagram
    User ||--o{ RefreshToken : "has"
    User ||--o{ UserAddress : "has"
    User ||--o{ Notification : "receives"
    User ||--o{ PropertyGroup : "creates"
    User ||--o{ PropertyGroupMember : "is member"
    User |o--o| Tenant : "portal login"

    OrgRole ||--o{ PropertyGroupMember : "grants OWNER/ADMIN/STAFF"
    PropertyGroup ||--o{ PropertyGroupMember : "has"

    PropertyGroup ||--o{ Subscription : "subscribes"
    SubscriptionPlan ||--o{ Subscription : "defines"
    Subscription ||--o{ SubscriptionInvoice : "bills"
    Subscription ||--o{ SubscriptionEvent : "logs"
    SubscriptionPlan }o--o{ FeatureMenu : "via SubscriptionPlanMenu"
    SubscriptionPlan }o--o{ FeaturePermission : "via SubscriptionPlanPermission"
    AccessRole }o--o{ AccessMenu : "via AccessRoleMenu"
    AccessRole }o--o{ AccessPermission : "via AccessRolePermission"
    User ||--o{ UserAccessRole : "team roles (SYSTEM_ADMIN only)"
    AccessRole ||--o{ UserAccessRole : "held by"

    PropertyGroup ||--o{ Property : "owns"
    Property ||--o{ Unit : "contains"
    Unit ||--o{ UnitSlot : "has beds"
    Unit ||--o{ UnitAddon : "links"
    UnitSlot |o--o{ UnitAddon : "slot-level"
    UnitAddonCatalog ||--o{ UnitAddon : "defines"
    Unit |o--o{ Meter : "submetered by"
    Meter ||--o{ UtilityReading : records
    UnitAddonCatalog ||--o{ UtilityAccount : prices
    UtilityAccount ||--o{ UtilityAccountMember : covers
    UtilityAccount ||--o{ AllocationRun : computes
    AllocationRun ||--o{ AllocationShare : splits

    PropertyGroup ||--o{ Tenant : "has"
    PropertyGroup ||--o{ Inquiry : "receives"
    Inquiry }o--o| Unit : "about"
    Inquiry }o--o| Tenant : "converts to"

    Tenant ||--o{ Lease : "signs"
    Unit ||--o{ Lease : "leased as whole"
    UnitSlot |o--o{ Lease : "leased as bed"
    Property ||--o{ Lease : "in"
    Lease |o--o{ Lease : "renewed from"
    Lease ||--o{ LeaseRentSchedule : "rent history"
    Lease ||--o{ LeaseDocument : "files"
    Lease ||--o{ DepositLedger : "deposit entries"
    Lease ||--o{ MoveOutInspection : "settles"

    Lease ||--o{ Invoice : "billed via"
    Invoice ||--o{ InvoiceLine : "itemized as"
    UtilityReading }o--o| InvoiceLine : "billed on"
    Lease ||--o{ Payment : "paid via"
    Payment ||--o{ PaymentAllocation : "allocated"
    Payment ||--o{ PaymentRefund : "refunded by"
    Invoice ||--o{ PaymentAllocation : "settled by"
    Payment ||--o{ PaymentTransaction : "gateway attempts"
    Invoice |o--o{ DepositLedger : "applied to rent"

    PropertyGroup ||--o{ AuditTrail : "logs"
    User |o--o{ AuditTrail : "actor"
```

Not in the schema (planned, see [STATUS.md](STATUS.md)): `CaretakerAssignment`, `BillingReminderSetting`.

---

## 4. Domain detail

### 4.1 Identity, orgs, membership

```mermaid
erDiagram
    User {
        string id PK
        string email UK
        string password "bcrypt, 12 rounds"
        enum role "ADMIN | USER"
        enum userType "SYSTEM_ADMIN | LANDLORD | TENANT"
        bool isEmailVerified
        int failedLoginAttempts "locks after 5"
        datetime lockedUntil "15 min"
    }
    RefreshToken {
        string id PK
        string token UK
        string userId FK
        datetime expiresAt "7 d, rotated"
    }
    PropertyGroup {
        string id PK
        int pgNumber UK "autoincrement"
        string groupName
        string currencyCode "PHP"
        string timezone "Asia/Manila"
        int defaultBillingDay
        int defaultGraceDays
        int defaultBillingCutoffDays
        enum defaultProrationMethod
        bool isSuspended "admin hold; nonpayment is Subscription.status"
        enum suspensionReason "SECURITY|FRAUD|TERMS_VIOLATION|ADMINISTRATIVE_REVIEW|OTHER"
        datetime suspendedAt
        string suspendedBy FK "User, SET NULL"
        string suspensionNote
        datetime reinstatedAt
        string reinstatedBy FK "User, SET NULL"
        datetime trialConsumedAt "once-per-org trial marker"
        string createdBy FK
    }
    OrgRole {
        string id PK
        string code UK "OWNER | ADMIN | STAFF"
    }
    PropertyGroupMember {
        string id PK
        string propertyGroupId FK
        string userId FK
        string roleId FK
        datetime acceptedAt "NULL = pending invite"
        boolean hasAllProperties "default true; false = only PropertyMemberAccess rows (STAFF only)"
    }
    PropertyMemberAccess {
        string id PK
        string propertyGroupId FK
        string memberId FK
        string propertyId FK
        datetime createdAt
    }
    User ||--o{ RefreshToken : has
    User ||--o{ PropertyGroup : creates
    User ||--o{ PropertyGroupMember : joins
    PropertyGroup ||--o{ PropertyGroupMember : has
    OrgRole ||--o{ PropertyGroupMember : grants
    PropertyGroupMember ||--o{ PropertyMemberAccess : "limited to"
    Property ||--o{ PropertyMemberAccess : "visible to"
```

A user is **platform-typed** (`userType`) and **org-roled** (`OrgRole` via membership). A pending invite (`acceptedAt IS NULL`) gets 403 from `OrgScopeGuard`; a non-member gets 404.

**Property-scoped staff.** `PropertyGroupMember.hasAllProperties` defaults to `true`. A STAFF member with `false` only reaches the properties listed in `PropertyMemberAccess` (hard-deletable join, unique per member and property). `OrgScopeGuard` resolves the list once per request (`request.allowedPropertyIds`, `null` = all) and services filter with `common/helpers/property-access.helper.ts`. Out-of-scope records answer 404, never 403. OWNER and ADMIN are never narrowed. Owners set it at invite time (`hasAllProperties` or `propertyIds`, required for STAFF) or later with `PUT /property-groups/:pgId/members/:mId/property-access`.

### 4.2 Subscription, plan entitlements, and access roles

```mermaid
erDiagram
    SubscriptionPlan {
        string id PK
        string planName
        string slug UK
        decimal priceAmount
        enum billingInterval "MONTHLY | ANNUAL"
        int trialDays
        int propertyLimit
        int unitLimit
        int unitLimitPerProperty
        int tenantLimit "0 = unlimited on every catalog plan"
        int memberLimit "staff seats incl. owner, 0 = unlimited"
        int accessPolicyVersion "bump to bust entitlement cache"
        bool isPublic
        bool isActive
    }
    Subscription {
        string id PK
        string propertyGroupId FK
        string subscriptionPlanId FK
        enum status "TRIALING|ACTIVE|PAST_DUE|GRACE|SUSPENDED|CANCELED|EXPIRED"
        enum provisioningMode "SELF_SERVE | ADMIN_ASSIGNED | COMPLIMENTARY"
        decimal priceAmount "price paid; NULL = plan list price"
        datetime currentPeriodEnd
        bool isOverLimit
    }
    SubscriptionInvoice {
        string id PK
        string subscriptionId FK
        string invoiceNumber
        decimal total
        enum status
        int attemptCount "dunning"
    }
    SubscriptionEvent {
        bigint id PK
        string subscriptionId FK
        enum eventType
        string fromPlanId FK
        string toPlanId FK
        string actorUserId FK
    }
    FeatureMenu {
        string id PK
        string code UK "LANDLORD_PROPERTIES ..."
        string routePattern
    }
    FeaturePermission {
        string id PK
        string code UK "PROPERTY_CREATE ..."
        string moduleCode
    }
    AccessRole {
        string id PK
        string code UK
        enum scope "SYSTEM_ADMIN | LANDLORD | BOTH"
        bool isSystem
    }
    AccessMenu {
        string id PK
        string code UK
        enum scope
        string routePattern
        bool isVisible
    }
    AccessPermission {
        string id PK
        string code UK "ADMIN_USER_EDIT ..."
        string label
        string groupName
        bool isActive
    }
    UserAccessRole {
        string userId FK
        string roleId FK
        string assignedBy
        datetime assignedAt
    }
    SubscriptionPlan ||--o{ Subscription : defines
    Subscription ||--o{ SubscriptionInvoice : bills
    Subscription ||--o{ SubscriptionEvent : logs
    SubscriptionPlan }o--o{ FeatureMenu : "SubscriptionPlanMenu"
    SubscriptionPlan }o--o{ FeaturePermission : "SubscriptionPlanPermission"
    AccessRole }o--o{ AccessMenu : "AccessRoleMenu"
    AccessRole }o--o{ AccessPermission : "AccessRolePermission"
    AccessRole ||--o{ UserAccessRole : "held by"
```

> **Two separate catalogs.** `FeatureMenu`/`FeaturePermission` gate **landlord features by plan** (read by `PlanAccessGuard`). `AccessRole`/`AccessMenu`/`AccessPermission` are the **RentHub team's** roles, screens and actions; `UserAccessRole` gives them to `SYSTEM_ADMIN` users and `AdminPermissionGuard` enforces them ([DECISIONS.md D-17](DECISIONS.md)). A person's access is the union over all roles they hold; only `SYSTEM_ADMIN` users may have rows (checked in the service, not the database). Migration `20261228100000_team_roles` backfills every existing `SYSTEM_ADMIN` user to `SUPER_ADMIN`. Do not merge the two catalogs.

### 4.3 Property → Unit → Slot, add-ons, meter readings

```mermaid
erDiagram
    Property {
        string id PK
        string propertyGroupId FK
        enum propertyType
        string propertyName
        string city
        string imageUrl
        bool isListedPublicly
    }
    Unit {
        string id PK
        string propertyId FK
        string propertyGroupId FK
        string unitName "UK per property"
        enum unitType
        enum occupancyMode "WHOLE | SLOTTED"
        decimal monthlyRent
        int capacity
        enum status "AVAILABLE|RESERVED|PARTIALLY_OCCUPIED|OCCUPIED|MAINTENANCE|NOT_AVAILABLE"
    }
    UnitSlot {
        string id PK
        string unitId FK
        string slotLabel "UK per unit"
        decimal monthlyRent "NULL = inherit unit"
        enum status
    }
    UnitAddonCatalog {
        string id PK
        string propertyGroupId FK "NULL = platform-wide"
        string name
        enum billingType "FIXED_AMENITY | FLAT_FEE | METERED"
        enum billingFrequency "MONTHLY|QUARTERLY|ANNUAL|ONE_TIME"
        string unitOfMeasure "kWh, m3"
        decimal defaultRate
    }
    UnitAddon {
        string id PK
        string unitId FK
        string unitSlotId FK "optional"
        string addonCatalogId FK
        decimal rate
        string meterNumber
        enum costSplitMode "WHOLE_UNIT|PER_OCCUPIED_SLOT|PER_CAPACITY"
        datetime effectiveFrom
        datetime effectiveUntil
    }
    UtilityReading {
        string id PK
        string meterId FK
        string unitAddonId FK "legacy, optional"
        date readingDate "UK with meter, voided excluded"
        enum kind "INITIAL|REGULAR|FINAL|ESTIMATE"
        enum status "RECORDED|BILLED|VOIDED"
        decimal previousReading
        decimal currentReading "CHECK >= previous"
        string allocationRunId FK "NULL = unbilled"
        string photoUrl "storage key"
    }
    Meter {
        string id PK
        string unitId FK "NULL unless SUBMETER"
        string addonCatalogId FK
        enum kind "MAIN|SUBMETER|COMMON_AREA"
        decimal multiplier
        date installedAt
        date removedAt
        string replacedByMeterId FK
    }
    UtilityAccount {
        string id PK
        string propertyId FK
        string addonCatalogId FK
        enum pricingMode "TARIFF (others unbuilt)"
        decimal tariffRate
        bool autoFinalize
    }
    UtilityAccountMember {
        string accountId FK
        string unitId FK
        enum role "METERED|INCLUDED|..."
        enum costSplitMode
        date effectiveFrom
        date effectiveUntil
    }
    AllocationRun {
        string id PK
        string accountId FK "one DRAFT per account"
        enum status "DRAFT|FINALIZED|VOID"
        string inputHash "stale-draft check"
    }
    AllocationShare {
        string runId FK
        string leaseId FK "NULL = vacancy"
        decimal quantity
        decimal amount
        enum disposition "BILL_TENANT|OWNER_ABSORBS|DEPOSIT_DEDUCTION"
        string invoiceLineId FK "bound at issue"
    }
    LeaseOccupantCount {
        string leaseId FK
        int occupantCount
        date effectiveFrom
    }
    Property ||--o{ Unit : contains
    Unit ||--o{ UnitSlot : "bed spaces"
    Unit ||--o{ UnitAddon : links
    UnitSlot |o--o{ UnitAddon : "slot-level"
    UnitAddonCatalog ||--o{ UnitAddon : defines
    Unit |o--o{ Meter : "submetered by"
    Meter ||--o{ UtilityReading : records
    UnitAddonCatalog ||--o{ UtilityAccount : prices
    UtilityAccount ||--o{ UtilityAccountMember : covers
    UtilityAccount ||--o{ AllocationRun : computes
    AllocationRun ||--o{ AllocationShare : splits
```

`unitsConsumed` and `amountComputed` on readings are **GENERATED columns** Prisma can't write; read them via `UtilityReadingView`.

### 4.4 Leasing, billing, payments, deposits

```mermaid
erDiagram
    Tenant {
        string id PK
        string propertyGroupId FK
        string userId FK "NULL until portal invite"
        string email "UK per org"
        string phone "UK per org"
        enum status "PROSPECT|ACTIVE|MOVED_OUT|BLACKLISTED"
        string sourceInquiryId FK
    }
    Lease {
        string id PK
        string leaseNumber "UK per org"
        string tenantId FK
        string unitId FK
        string unitSlotId FK "NULL = whole unit"
        enum status "DRAFT..CLOSED, 7 states"
        enum leaseType "MONTHLY|DAILY|FIXED"
        date startDate
        date endDate
        date moveInDate
        date moveOutDate
        int billingDay "1-31"
        int billingCutoffDays
        int gracePeriodDays
        enum prorationMethod
        decimal rentAmount
        decimal securityDeposit
        string renewedFromLeaseId FK
    }
    LeaseRentSchedule {
        string id PK
        string leaseId FK
        decimal rentAmount
        date effectiveFrom
        date effectiveUntil "NULL = open"
    }
    Invoice {
        string id PK
        string leaseId FK
        string invoiceNumber "UK per org"
        date periodStart "UK with leaseId"
        date periodEnd
        date dueDate
        enum status "DRAFT|ISSUED|PARTIAL|PAID|OVERDUE|VOID"
        decimal subtotal
        decimal total
        decimal amountPaid
    }
    InvoiceLine {
        string id PK
        string invoiceId FK
        enum lineType "RENT|PRORATED_RENT|ADDON_*|LATE_FEE|CREDIT|..."
        decimal quantity
        decimal unitRate
        decimal amount
        string sourceType "lease_rent_schedule | unit_addon | utility_reading"
        string sourceId
    }
    Payment {
        string id PK
        string leaseId FK
        decimal amount
        enum method "CASH|GCASH|MAYA|BANK_TRANSFER|..."
        enum status "PENDING_REVIEW|CONFIRMED|REJECTED|REFUNDED"
        string proofUrl
        string idempotencyKey
    }
    PaymentAllocation {
        string id PK
        string paymentId FK
        string invoiceId FK
        decimal amount "SUM <= payment.amount (trigger)"
    }
    PaymentRefund {
        string id PK
        string paymentId FK
        decimal amount "SUM per payment <= payment.amount (trigger); append-only"
        enum method "how the money went back"
        datetime refundedAt
        string reason
        string reference
        string proofUrl
        string recordedBy FK
    }
    PaymentTransaction {
        string id PK
        string paymentId FK
        string transactionRef
        string gatewayName
        enum status
        json providerResponse
    }
    DepositLedger {
        string id PK
        string leaseId FK
        enum entryType "COLLECTED|DEDUCTION|REFUND|FORFEITURE|APPLIED_TO_RENT|CARRIED_FORWARD"
        decimal amount
        string relatedInvoiceId FK
        string relatedLeaseId FK "carry-over"
    }
    MoveOutInspection {
        string id PK
        string leaseId FK
        json items
        datetime tenantAcknowledgedAt
    }
    Tenant ||--o{ Lease : signs
    Lease |o--o{ Lease : "renewal chain"
    Lease ||--o{ LeaseRentSchedule : "rent history"
    Lease ||--o{ Invoice : "billed via"
    Invoice ||--o{ InvoiceLine : "itemized as"
    Lease ||--o{ Payment : "paid via"
    Payment ||--o{ PaymentAllocation : allocated
    Invoice ||--o{ PaymentAllocation : "settled by"
    Payment ||--o{ PaymentTransaction : "gateway attempts"
    Lease ||--o{ DepositLedger : "deposit"
    Lease ||--o{ MoveOutInspection : settles
    Invoice |o--o{ DepositLedger : "applied to rent"
```

`Invoice.balance` is a **GENERATED** column — read it via `InvoiceBalanceView`. Payments are *receipts*; `PaymentAllocation` decides which invoice each peso settles (partial payments, credit, refunds that reverse allocations).

`PaymentRefund` is **append-only**: triggers reject UPDATE and DELETE (a cascade from a parent delete is allowed) and reject any insert that would push a payment's total refunds above its captured amount. The refund endpoint refunds the whole remaining amount; partial refunds need a rule for which allocations to reverse and are not built. Deposit settlements are not refunds; they stay in `DepositLedger`.

### 4.5 Cross-cutting

```mermaid
erDiagram
    Inquiry {
        string id PK
        string propertyGroupId FK
        string unitId FK
        string unitSlotId FK
        enum status
        string convertedTenantId FK
        string sourcePath
        json utm
    }
    Notification {
        string id PK
        string userId FK
        string propertyGroupId FK "NULL = platform notice"
        enum type
        enum channel "IN_APP|EMAIL|SMS|PUSH"
        datetime readAt
        datetime sentAt
        datetime failedAt
        int attemptCount
    }
    AuditTrail {
        bigint id PK
        string userId FK
        string propertyGroupId FK
        enum action "INSERT | UPDATE | DELETE"
        string tableName
        string recordId
        json oldValues
        json newValues
        string requestId
    }
```

---

## 5. Lease state machine

Defined in [`src/leases/lease-state-machine.ts`](../src/leases/lease-state-machine.ts) — the transition table is the **only** thing that writes `status`. One endpoint per transition; illegal ones return **409** naming the allowed sources.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PENDING_MOVE_IN: commit (operator)
    PENDING_MOVE_IN --> ACTIVE: activate (operator)
    ACTIVE --> EXPIRED: expire (worker, endDate passed)
    ACTIVE --> TERMINATED: terminate (operator)
    DRAFT --> CANCELLED: cancel
    PENDING_MOVE_IN --> CANCELLED: cancel
    EXPIRED --> CLOSED: close (deposit balance = 0)
    TERMINATED --> CLOSED: close (deposit balance = 0)
    CLOSED --> [*]
    CANCELLED --> [*]
```

`commit` reserves the slot *inside* the transaction and relies on the partial unique index, so two concurrent commits on one bed produce exactly one winner. Billable status: `ACTIVE` only.

## 6. Invoice and unit status

```mermaid
stateDiagram-v2
    direction LR
    [*] --> DRAFT
    DRAFT --> ISSUED: issue
    ISSUED --> PARTIAL: partial payment
    ISSUED --> PAID: paid in full
    PARTIAL --> PAID
    ISSUED --> OVERDUE: past due + grace
    PARTIAL --> OVERDUE
    OVERDUE --> PAID
    DRAFT --> VOID
    ISSUED --> VOID
```

Issued invoices are immutable; changes go through `credit` / `void`. `BillingRunService` also moves `ISSUED/PARTIAL → OVERDUE` and applies late fees. The authoritative rules are in `InvoicesService` and `BillingRunService` — this diagram is a summary, not a spec.

---

## 7. DB objects Prisma cannot express

Created in raw SQL migrations (`20260902231500_v4_mandatory_constraints`) and asserted by `npm run check:db`:

| Object | Guarantees |
|---|---|
| `uq_lease_unit_live` | one live lease per WHOLE unit |
| `uq_lease_slot_live` | one live lease per bed slot |
| `trg_lease_slot_matches_unit` | slot must belong to the lease's unit and unit must be SLOTTED |
| `uq_invoice_lease_period` | `UNIQUE(leaseId, periodStart)` — double-billing guard |
| `uq_invoice_number_org`, `uq_lease_number_org` | per-org number sequences |
| `trg_allocation_within_payment` | allocations never exceed payment amount |
| `uq_tenant_email_org`, `uq_tenant_phone_org` | tenant uniqueness per org, not global |
| `uq_reading_meter_date` | one live reading per meter per date |
| `uq_meter_unit_live`, `chk_meter_kind_unit`, `trg_meter_unit_in_property` | one live submeter per unit and utility; only submeters have a unit, in the meter's property |
| `uq_account_member_live`, `trg_utility_member_rules` | a unit is in one account per utility |
| `uq_allocation_draft_account` | one DRAFT run per account |
| `uq_occupant_count_live`, `chk_occupant_count_positive` | one open headcount per lease, at least 1 |
| `uq_subscription_org_live`, `uq_slot_label_unit`, `uq_unit_addon_live`, `uq_unit_number_property`, `uq_member_user_org`, `uq_user_default_address` | supporting uniqueness |
| `InvoiceBalanceView`, `UtilityReadingView` | read paths for GENERATED columns |

`prisma migrate diff` proposes **dropping** these on every future migration. `check:db` lints migration files for exactly that. Never accept an auto-generated `DROP INDEX` for a `uq_*` object.

## 8. Maintaining this file

- Changing a model? Update the §3 map, the §4 domain block, and the scope table in §1 in the **same change**.
- Adding a model? Classify it in `SCOPE_CONFIG` first (compile error otherwise), then `npm run gen:relations`.
- Diagram attributes are a curated subset; the schema is exhaustive.
