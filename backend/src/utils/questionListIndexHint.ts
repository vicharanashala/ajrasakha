import type { AggregateOptions, Document } from 'mongodb';

// Same keys as the questions_list_sort index.
export const QUESTION_LIST_SORT_INDEX = { createdAt: -1, _id: -1 } as const;

// Sources that make up most questions. For the others the sort index reads many
// rows per match, so MongoDB is left to choose.
const BROAD_SOURCES = new Set(['AGRI_EXPERT']);

const excludesOnly = (value: any, operator: '$ne' | '$nin'): boolean =>
  !!value &&
  typeof value === 'object' &&
  Object.keys(value).length === 1 &&
  operator in value;

// True when the filter keeps most questions, so walking the sort index finds a page quickly.
function isBroadFilter(filter: Document): boolean {
  return Object.entries(filter).every(([field, value]) => {
    switch (field) {
      case 'isTesting':
      case 'isTrainingQuestion':
      case 'pae_review':
        return excludesOnly(value, '$ne');
      case 'status':
        return excludesOnly(value, '$nin');
      case 'source':
        return (
          Array.isArray(value?.$in) &&
          value.$in.some((source: string) => BROAD_SOURCES.has(source))
        );
      case 'totalAnswersCount':
        return !(Number(value?.$gte) > 0);
      case 'createdAt':
        return true; // bounds the index scan itself
      default:
        return false;
    }
  });
}

/**
 * Pins the default questions list to its sort index.
 *
 * The cached plan is shared by every page. A deep page does over 10x the work of the
 * first one, so MongoDB re-plans and trials every status/source index, each with an
 * in-memory sort of full documents (400MB+ per request in production).
 */
export function questionListIndexHint(
  filter: Document,
  sortStage: Document,
): Pick<AggregateOptions, 'hint'> {
  return 'createdAt' in sortStage && isBroadFilter(filter)
    ? { hint: { ...QUESTION_LIST_SORT_INDEX } }
    : {};
}
