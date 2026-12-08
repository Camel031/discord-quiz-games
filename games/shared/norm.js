/**
 * Normalize text for answer comparison. Must match textnorm.norm in Python;
 * games/shared/norm_cases.json holds the cases both sides are checked against.
 */
export function norm(text) {
  return String(text)
    .replace(/台/g, '臺')
    .replace(/恒/g, '恆')
    .normalize('NFKD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, '');
}
