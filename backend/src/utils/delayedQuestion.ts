// Single definition of "delayed" for questions.
//
// A question is delayed when its stored status is `delayed`, or when it is still `open`
// and its 2-hour response timer has run out. The timer runs from createdAt and is
// extended by any hold time (accumulatedHoldMs). Questions under PAE review are excluded.
//
// The list view shows an open question past its timer as delayed, so the status filter,
// the status summary (TOTAL pill) and the list must all use this same rule.

export const DELAYED_TIMER_MS = 2 * 60 * 60 * 1000;

const deadlineExpr = (now: Date) => ({
  $lte: [
    { $add: ['$createdAt', DELAYED_TIMER_MS, { $ifNull: ['$accumulatedHoldMs', 0] }] },
    now,
  ],
});

/** Query clause matching delayed questions (use inside a `$and`/`$or` filter). */
export const delayedStatusClause = (now: Date = new Date()) => ({
  $or: [
    { status: { $regex: '^delayed$', $options: 'i' } },
    {
      $and: [
        { status: 'open' },
        { pae_review: { $ne: true } },
        { $expr: deadlineExpr(now) },
      ],
    },
  ],
});

/** Aggregation expression that maps overdue open questions to `delayed`, otherwise keeps `$status`. */
export const displayStatusExpr = (now: Date = new Date()) => ({
  $cond: [
    {
      $and: [
        { $eq: ['$status', 'open'] },
        { $ne: ['$pae_review', true] },
        deadlineExpr(now),
      ],
    },
    'delayed',
    '$status',
  ],
});
