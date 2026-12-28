import { Logger } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { checkSubscriptionLimit } from './subscription-limit.helper';
import { lockOrganizationCapacity } from './space-usage.helper';

const logger = new Logger('MemberInvitation');

/**
 * Turns a pending invitation into a membership.
 *
 * A pending invitation already holds its seat (see `countUsage` for seats), so
 * accepting never adds one. The re-check exists for what changed since the
 * invite was sent: the plan was downgraded below the number of seats in use, or
 * the organization has lapsed into grace. In either case the seat is refused
 * with the same 402 as an invite would get, and the invitation stays pending.
 *
 * Runs under the organization's capacity lock so it cannot interleave with an
 * invite or a downgrade-driven recount.
 *
 * Returns false when the row was no longer pending (accepted, declined or
 * archived by someone else first), so a double click is a no-op, not an error.
 */
export async function acceptPendingMembership(
  tx: Prisma.TransactionClient,
  member: { id: string; propertyGroupId: string },
  now: Date = new Date(),
): Promise<boolean> {
  await lockOrganizationCapacity(tx, member.propertyGroupId);
  await checkSubscriptionLimit(tx, member.propertyGroupId, 'seat', {
    requested: 0,
  });
  const { count } = await tx.propertyGroupMember.updateMany({
    where: { id: member.id, acceptedAt: null, deletedAt: null },
    data: { acceptedAt: now },
  });
  return count === 1;
}

/**
 * Accepts every pending invitation of a user who has just proven they own the
 * mailbox by setting a password from the invite link. A seat that no longer
 * fits does not block the password setup: that invitation stays pending and is
 * visible (and retryable) from the invitations list.
 */
export async function acceptInvitationsAfterSetup(
  db: PrismaService,
  userId: string,
): Promise<{ accepted: number; stillPending: number }> {
  const pending = await db.propertyGroupMember.findMany({
    where: { userId, acceptedAt: null, deletedAt: null },
    select: { id: true, propertyGroupId: true },
  });
  let accepted = 0;
  let stillPending = 0;
  for (const member of pending) {
    try {
      const ok = await db.$transaction((tx) =>
        acceptPendingMembership(tx, member),
      );
      if (ok) accepted += 1;
    } catch (error) {
      stillPending += 1;
      logger.warn(
        `Invitation ${member.id} stays pending after password setup: ${
          (error as Error).message
        }`,
      );
    }
  }
  return { accepted, stillPending };
}
