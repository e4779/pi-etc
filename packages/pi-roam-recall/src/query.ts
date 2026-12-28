export type MatchMode = "or" | "all" | "phrase";

/** Quote one term for FTS5: embedded quotes are doubled, so a term like
 *  `pi-recall` or `a & b` is searched literally instead of being parsed
 *  as an operator expression. */
const quoteTerm = (term: string): string => `"${term.replace(/"/g, '""')}"`;

export const buildMatchExpr = (terms: string[], mode: MatchMode): string => {
  if (mode === "phrase") return quoteTerm(terms.join(" "));
  const joiner = mode === "all" ? " AND " : " OR ";
  return terms.map(quoteTerm).join(joiner);
};
