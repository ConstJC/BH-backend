import { ConflictException } from '@nestjs/common';
import { LeaseStatus } from '../generated/prisma/client';
import {
  assertTransition,
  availableTransitions,
  BILLABLE_STATUSES,
  canTransition,
  isFreelyEditable,
  LEASE_TRANSITIONS,
  operatorTransitions,
  type LeaseTransition,
  OCCUPYING_STATUSES,
  TERMINAL_STATUSES,
} from './lease-state-machine';

const ALL_STATUSES = Object.values(LeaseStatus);
const ALL_TRANSITIONS = Object.keys(LEASE_TRANSITIONS) as LeaseTransition[];

/**
 * Gate 1: "All 7 states reachable · every transition has an endpoint and a
 * test · illegal transitions 409."
 */
describe('lease state machine', () => {
  it('defines all seven states', () => {
    expect(ALL_STATUSES).toHaveLength(7);
    expect(ALL_STATUSES).toEqual(
      expect.arrayContaining([
        'DRAFT',
        'PENDING_MOVE_IN',
        'ACTIVE',
        'EXPIRED',
        'TERMINATED',
        'CLOSED',
        'CANCELLED',
      ]),
    );
  });

  it('makes every state reachable', () => {
    // v2.1's EXPIRED was unreachable, so leases billed forever. Every state
    // other than the DRAFT entry point must be some transition's target.
    const reachable = new Set<string>([LeaseStatus.DRAFT]);
    for (const transition of ALL_TRANSITIONS) {
      reachable.add(LEASE_TRANSITIONS[transition].to);
    }
    for (const status of ALL_STATUSES) {
      expect([...reachable]).toContain(status);
    }
  });

  it('gives every transition a named endpoint or trigger', () => {
    for (const transition of ALL_TRANSITIONS) {
      const spec = LEASE_TRANSITIONS[transition];
      expect(spec.via).toBeTruthy();
      expect(spec.from.length).toBeGreaterThan(0);
      expect(spec.description.length).toBeGreaterThan(20);
    }
  });

  describe('the happy path', () => {
    it('walks DRAFT → PENDING_MOVE_IN → ACTIVE → EXPIRED → CLOSED', () => {
      let status: LeaseStatus = LeaseStatus.DRAFT;
      status = assertTransition(status, 'commit');
      expect(status).toBe(LeaseStatus.PENDING_MOVE_IN);
      status = assertTransition(status, 'activate');
      expect(status).toBe(LeaseStatus.ACTIVE);
      status = assertTransition(status, 'expire');
      expect(status).toBe(LeaseStatus.EXPIRED);
      status = assertTransition(status, 'close');
      expect(status).toBe(LeaseStatus.CLOSED);
    });

    it('walks the early-exit path ACTIVE → TERMINATED → CLOSED', () => {
      let status: LeaseStatus = LeaseStatus.ACTIVE;
      status = assertTransition(status, 'terminate');
      expect(status).toBe(LeaseStatus.TERMINATED);
      status = assertTransition(status, 'close');
      expect(status).toBe(LeaseStatus.CLOSED);
    });

    it('cancels from either pre-occupancy state', () => {
      expect(assertTransition(LeaseStatus.DRAFT, 'cancel')).toBe(
        LeaseStatus.CANCELLED,
      );
      expect(assertTransition(LeaseStatus.PENDING_MOVE_IN, 'cancel')).toBe(
        LeaseStatus.CANCELLED,
      );
    });
  });

  describe('illegal transitions', () => {
    it('refuses to activate a lease that was never committed', () => {
      // The DRAFT → ACTIVE shortcut v2.1 took on create, which reserved a unit
      // and started billing without anyone signing anything.
      expect(() => assertTransition(LeaseStatus.DRAFT, 'activate')).toThrow(
        ConflictException,
      );
    });

    it('refuses to close a lease that is still running', () => {
      // v2.1 closed straight from ACTIVE, collapsing occupancy and accounting
      // so a unit stayed unrentable while a deposit dispute dragged on.
      expect(() => assertTransition(LeaseStatus.ACTIVE, 'close')).toThrow(
        ConflictException,
      );
    });

    it('refuses to cancel a lease the tenant already moved into', () => {
      expect(() => assertTransition(LeaseStatus.ACTIVE, 'cancel')).toThrow(
        ConflictException,
      );
    });

    it('refuses to terminate a lease that has already ended', () => {
      expect(() => assertTransition(LeaseStatus.EXPIRED, 'terminate')).toThrow(
        ConflictException,
      );
      expect(() =>
        assertTransition(LeaseStatus.TERMINATED, 'terminate'),
      ).toThrow(ConflictException);
    });

    it('refuses every transition out of a terminal state', () => {
      for (const status of TERMINAL_STATUSES) {
        for (const transition of ALL_TRANSITIONS) {
          expect(() => assertTransition(status, transition)).toThrow(
            ConflictException,
          );
        }
      }
    });

    it('reports what was expected, machine-readably', () => {
      try {
        assertTransition(LeaseStatus.CLOSED, 'terminate');
        throw new Error('expected a ConflictException');
      } catch (error) {
        expect(error).toBeInstanceOf(ConflictException);
        const response = (error as ConflictException).getResponse() as {
          code: string;
          details: Record<string, unknown>;
        };
        expect(response.code).toBe('ILLEGAL_LEASE_TRANSITION');
        expect(response.details).toMatchObject({
          transition: 'terminate',
          currentStatus: 'CLOSED',
          allowedFrom: ['ACTIVE'],
          resultingStatus: 'TERMINATED',
        });
      }
    });

    it('rejects every combination the table does not allow', () => {
      // Exhaustive: 7 states x 6 transitions, so a table edit that widens a
      // transition has to be deliberate.
      const allowed = new Set(
        ALL_TRANSITIONS.flatMap((transition) =>
          LEASE_TRANSITIONS[transition].from.map(
            (from) => `${from}:${transition}`,
          ),
        ),
      );

      for (const status of ALL_STATUSES) {
        for (const transition of ALL_TRANSITIONS) {
          const isAllowed = allowed.has(`${status}:${transition}`);
          expect(canTransition(status, transition)).toBe(isAllowed);
          if (!isAllowed) {
            expect(() => assertTransition(status, transition)).toThrow(
              ConflictException,
            );
          }
        }
      }
    });
  });

  describe('state predicates', () => {
    it('accrues rent only while ACTIVE', () => {
      expect(BILLABLE_STATUSES).toEqual([LeaseStatus.ACTIVE]);
    });

    it('holds a unit or slot exclusively only once committed', () => {
      // A DRAFT reserves nothing, so several drafts may target the same bed —
      // which is exactly what the partial unique indexes encode.
      expect(OCCUPYING_STATUSES).toEqual([
        LeaseStatus.PENDING_MOVE_IN,
        LeaseStatus.ACTIVE,
      ]);
      expect(OCCUPYING_STATUSES).not.toContain(LeaseStatus.DRAFT);
      expect(OCCUPYING_STATUSES).not.toContain(LeaseStatus.EXPIRED);
    });

    it('allows free editing only in DRAFT', () => {
      expect(isFreelyEditable(LeaseStatus.DRAFT)).toBe(true);
      for (const status of ALL_STATUSES.filter(
        (s) => s !== LeaseStatus.DRAFT,
      )) {
        expect(isFreelyEditable(status)).toBe(false);
      }
    });
  });

  describe('availableTransitions', () => {
    it('lists what the UI may offer for each state', () => {
      expect(availableTransitions(LeaseStatus.DRAFT).sort()).toEqual([
        'cancel',
        'commit',
      ]);
      expect(availableTransitions(LeaseStatus.PENDING_MOVE_IN).sort()).toEqual([
        'activate',
        'cancel',
      ]);
      expect(availableTransitions(LeaseStatus.ACTIVE).sort()).toEqual([
        'expire',
        'terminate',
      ]);
      expect(availableTransitions(LeaseStatus.EXPIRED)).toEqual(['close']);
      expect(availableTransitions(LeaseStatus.TERMINATED)).toEqual(['close']);
      expect(availableTransitions(LeaseStatus.CLOSED)).toEqual([]);
      expect(availableTransitions(LeaseStatus.CANCELLED)).toEqual([]);
    });
  });

  describe('operatorTransitions', () => {
    it('drops expire from ACTIVE, because no endpoint performs it', () => {
      // The distinction is the point: a UI that renders a button per available
      // transition would offer "expire", which 404s. The worker owns it.
      expect(availableTransitions(LeaseStatus.ACTIVE)).toContain('expire');
      expect(operatorTransitions(LeaseStatus.ACTIVE)).toEqual(['terminate']);
    });

    it('leaves every other state untouched', () => {
      for (const status of [
        LeaseStatus.DRAFT,
        LeaseStatus.PENDING_MOVE_IN,
        LeaseStatus.EXPIRED,
        LeaseStatus.TERMINATED,
        LeaseStatus.CLOSED,
        LeaseStatus.CANCELLED,
      ]) {
        expect(operatorTransitions(status)).toEqual(
          availableTransitions(status),
        );
      }
    });

    it('names an endpoint for every transition it offers', () => {
      // If a transition is operator-driven, its `via` must say which POST does
      // it — otherwise the button has nowhere to go.
      for (const status of Object.values(LeaseStatus)) {
        for (const transition of operatorTransitions(status)) {
          expect(LEASE_TRANSITIONS[transition].via).toMatch(/^POST /);
        }
      }
    });
  });
});
