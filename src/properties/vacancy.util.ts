/** The day a lease stopped holding its unit: move-out, else termination, else its end. */
type EndedLease = {
  moveOutDate: Date | null;
  terminatedAt: Date | null;
  endDate: Date | null;
};

/**
 * When an empty unit became lettable: the most recent day a lease ended on it,
 * the day it came back from maintenance, or the day the unit was added when it
 * has never been let. Lets the landlord see "vacant for 12 days" instead of
 * only "vacant", without counting weeks it was closed for repairs.
 */
export function vacantSinceOf(
  createdAt: Date,
  ended: EndedLease[],
  backInServiceAt: Date | null = null,
): Date {
  let latest = createdAt;
  if (backInServiceAt && backInServiceAt.getTime() > latest.getTime()) {
    latest = backInServiceAt;
  }
  for (const lease of ended) {
    const day = lease.moveOutDate ?? lease.terminatedAt ?? lease.endDate;
    if (day && day.getTime() > latest.getTime()) latest = day;
  }
  return latest;
}
