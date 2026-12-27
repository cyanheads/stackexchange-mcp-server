/**
 * @fileoverview Apply Stack Exchange page limits before building requests.
 * @module mcp-server/tools/page-size
 */

/** Include the reduction alongside any site or continuation guidance. */
export function clampPageSize(
  requested: number,
  max: number,
  field: 'pageSize' | 'maxAnswers' | 'answersLimit' | 'limit' = 'pageSize',
): { size: number; notice?: string } {
  if (requested <= max) return { size: requested };
  return { size: max, notice: `Reduced ${field} from ${requested} to ${max}.` };
}
