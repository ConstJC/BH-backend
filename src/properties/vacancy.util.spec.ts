import { vacantSinceOf } from './vacancy.util';

const d = (value: string) => new Date(`${value}T00:00:00Z`);
const lease = (over: Partial<Parameters<typeof vacantSinceOf>[1][number]>) => ({
  moveOutDate: null,
  terminatedAt: null,
  endDate: null,
  ...over,
});

describe('vacantSinceOf', () => {
  it('falls back to the day the unit was added when it was never let', () => {
    expect(vacantSinceOf(d('2026-10-01'), [])).toEqual(d('2026-10-01'));
  });

  it('uses the latest day a lease ended', () => {
    const since = vacantSinceOf(d('2026-01-01'), [
      lease({ moveOutDate: d('2026-06-30') }),
      lease({ moveOutDate: d('2026-11-15') }),
    ]);
    expect(since).toEqual(d('2026-11-15'));
  });

  it('prefers move-out over termination over the planned end date', () => {
    expect(
      vacantSinceOf(d('2026-01-01'), [
        lease({
          moveOutDate: d('2026-05-01'),
          terminatedAt: d('2026-05-09'),
          endDate: d('2026-08-01'),
        }),
      ]),
    ).toEqual(d('2026-05-01'));
    expect(
      vacantSinceOf(d('2026-01-01'), [
        lease({ terminatedAt: d('2026-05-09'), endDate: d('2026-08-01') }),
      ]),
    ).toEqual(d('2026-05-09'));
    expect(
      vacantSinceOf(d('2026-01-01'), [lease({ endDate: d('2026-08-01') })]),
    ).toEqual(d('2026-08-01'));
  });

  it('never goes earlier than the day the unit was added', () => {
    expect(
      vacantSinceOf(d('2026-09-01'), [lease({ moveOutDate: d('2026-02-01') })]),
    ).toEqual(d('2026-09-01'));
  });

  it('restarts the count when the unit came back from maintenance', () => {
    expect(
      vacantSinceOf(
        d('2026-01-01'),
        [lease({ moveOutDate: d('2026-05-01') })],
        d('2026-08-10'),
      ),
    ).toEqual(d('2026-08-10'));
  });

  it('ignores a maintenance return that is older than the last move-out', () => {
    expect(
      vacantSinceOf(
        d('2026-01-01'),
        [lease({ moveOutDate: d('2026-09-01') })],
        d('2026-03-01'),
      ),
    ).toEqual(d('2026-09-01'));
  });
});
