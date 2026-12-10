import { ConflictException } from '@nestjs/common';
import { LeaseStatus } from '../generated/prisma/client';

/**
 * The lease state machine — the central correction in v4.
 *
 * v2.1 had three states (ACTIVE | CLOSED | EXPIRED) and no end date on the
 * lease at all, so EXPIRED was unreachable: leases billed forever and units
 * were never freed. It had no renewal and no termination either, so every
 * ending was a single `close`, which lost the distinction between a term
 * running out, a tenant leaving early, and an eviction — and with it any
 * ability to charge an early-exit fee or keep a tenure history.
 *
 * Seven states, and a transition only happens through the named endpoint that
 * owns it. Anything else is a 409.
 */
export type LeaseTransition =
  | 'commit'
  | 'activate'
  | 'expire'
  | 'terminate'
  | 'cancel'
  | 'close';

type TransitionSpec = {
  from: LeaseStatus[];
  to: LeaseStatus;
  /** How the transition is triggered, for the error message and the docs. */
  via: string;
  /**
   * Who can drive it.
   *
   * `expire` is the reason this field exists: it is a legal transition out of
   * ACTIVE, but only the worker performs it when endDate passes — there is no
   * endpoint. A UI that renders a button per available transition would offer
   * a control that 404s, so callers filter on this rather than on the list.
   */
  actor: 'operator' | 'worker';
  description: string;
};

export const LEASE_TRANSITIONS: Record<LeaseTransition, TransitionSpec> = {
  commit: {
    from: [LeaseStatus.DRAFT],
    to: LeaseStatus.PENDING_MOVE_IN,
    via: 'POST /leases/:id/commit',
    actor: 'operator',
    description:
      'Agreed and signed. Reserves the slot (or unit) inside the transaction and ' +
      'issues the deposit and advance invoice. No rent accrues yet — this is what ' +
      'lets a lease be signed today for a move-in next month.',
  },
  activate: {
    from: [LeaseStatus.PENDING_MOVE_IN],
    to: LeaseStatus.ACTIVE,
    via: 'POST /leases/:id/activate, or the worker on moveInDate',
    actor: 'operator',
    description:
      'Tenant in occupancy. Slot becomes OCCUPIED, the rent schedule is seeded, ' +
      'and the first invoice is prorated from the move-in day.',
  },
  expire: {
    from: [LeaseStatus.ACTIVE],
    to: LeaseStatus.EXPIRED,
    via: 'the worker when endDate has passed',
    actor: 'worker',
    description:
      'The term ran out with no renewal. Rent billing stops, the slot frees at ' +
      'moveOutDate, and a deposit settlement task opens. This state was ' +
      'unreachable in v2.1.',
  },
  terminate: {
    from: [LeaseStatus.ACTIVE],
    to: LeaseStatus.TERMINATED,
    via: 'POST /leases/:id/terminate',
    actor: 'operator',
    description:
      'Ended early. Carries a terminationReason and effective date, prorates the ' +
      'final period, and may add a TERMINATION_FEE line. Distinguishing this from ' +
      'a normal ending is what makes early-exit fees and eviction records possible.',
  },
  cancel: {
    from: [LeaseStatus.DRAFT, LeaseStatus.PENDING_MOVE_IN],
    to: LeaseStatus.CANCELLED,
    via: 'POST /leases/:id/cancel',
    actor: 'operator',
    description:
      'Abandoned before move-in. Releases the slot and voids any issued deposit ' +
      'or advance invoice, or refunds it through the deposit ledger if already paid.',
  },
  close: {
    from: [LeaseStatus.EXPIRED, LeaseStatus.TERMINATED],
    to: LeaseStatus.CLOSED,
    via: 'POST /leases/:id/close',
    actor: 'operator',
    description:
      'Accounting closed. Requires the deposit ledger balance to be zero — ' +
      'refunded, forfeited, applied or carried forward. Rejects with 422 if it ' +
      'is not, which is the fix for v2.1 accepting a depositDisposition and ' +
      'discarding it.',
  },
};

/** States in which rent accrues and the billing worker enrols the lease. */
export const BILLABLE_STATUSES: LeaseStatus[] = [LeaseStatus.ACTIVE];

/**
 * States that hold a unit or slot exclusively.
 *
 * These are the two the partial unique indexes uq_lease_unit_live and
 * uq_lease_slot_live are built on: a DRAFT reserves nothing, so several drafts
 * may target the same bed, and only a commit makes the hold exclusive.
 */
export const OCCUPYING_STATUSES: LeaseStatus[] = [
  LeaseStatus.PENDING_MOVE_IN,
  LeaseStatus.ACTIVE,
];

/** Terminal states: nothing follows them. */
export const TERMINAL_STATUSES: LeaseStatus[] = [
  LeaseStatus.CLOSED,
  LeaseStatus.CANCELLED,
];

/** A DRAFT is freely editable; after commit only dates and terms are mutable. */
export function isFreelyEditable(status: LeaseStatus): boolean {
  return status === LeaseStatus.DRAFT;
}

export function canTransition(
  from: LeaseStatus,
  transition: LeaseTransition,
): boolean {
  return LEASE_TRANSITIONS[transition].from.includes(from);
}

/**
 * Asserts the transition is legal, or throws 409 naming what was expected.
 *
 * Every state change in the service goes through here rather than writing
 * `status` directly, so an illegal transition cannot be introduced by editing
 * one service method.
 */
export function assertTransition(
  from: LeaseStatus,
  transition: LeaseTransition,
): LeaseStatus {
  const spec = LEASE_TRANSITIONS[transition];
  if (!spec.from.includes(from)) {
    throw new ConflictException({
      code: 'ILLEGAL_LEASE_TRANSITION',
      message:
        `Cannot ${transition} a lease in ${from}. ` +
        `${spec.via} applies to ${spec.from.join(' or ')}.`,
      details: {
        transition,
        currentStatus: from,
        allowedFrom: spec.from,
        resultingStatus: spec.to,
      },
    });
  }
  return spec.to;
}

/** Every transition reachable from a state, for the lease detail response. */
export function availableTransitions(from: LeaseStatus): LeaseTransition[] {
  return (Object.keys(LEASE_TRANSITIONS) as LeaseTransition[]).filter(
    (transition) => canTransition(from, transition),
  );
}

/**
 * The subset of `availableTransitions` an operator can actually trigger.
 *
 * This is what a UI should build its buttons from. It excludes `expire`,
 * which has no endpoint and belongs to the worker.
 */
export function operatorTransitions(from: LeaseStatus): LeaseTransition[] {
  return availableTransitions(from).filter(
    (transition) => LEASE_TRANSITIONS[transition].actor === 'operator',
  );
}
