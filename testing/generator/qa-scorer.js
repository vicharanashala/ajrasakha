/**
 * Static QA Quality Scorer for generated test files.
 * Prevents shallow/tautological tests (e.g. `expect(true).toBe(true)`) from passing as "QA-grade".
 */
export function scoreGeneratedTest(content, language = 'ts') {
  if (!content || typeof content !== 'string') {
    return {
      score: 0,
      grade: 'D',
      testCount: 0,
      meaningfulAssertions: 0,
      tautologyCount: 0,
      hasNegativeOrBoundary: false,
      hasAuthOrRbac: false,
      hasMockVerification: false,
      warnings: ['Empty test content'],
    };
  }

  const isPy = language === 'py';
  const warnings = [];

  const testMatches = isPy
    ? [...content.matchAll(/^(?:async\s+)?def\s+test_[a-zA-Z0-9_]+/gm)]
    : [...content.matchAll(/\b(?:it|test)\s*\(/g)];
  const testCount = testMatches.length;

  const assertionMatches = isPy
    ? [...content.matchAll(/^\s*assert\b.+|pytest\.raises\(/gm)]
    : [...content.matchAll(/\bexpect\s*\(/g)];

  // Detect tautological / placeholder assertions
  const tautologyPatterns = isPy
    ? [
        /^\s*assert\s+True\s*$/gm,
        /assert\s+\w+\s+is\s+not\s+None\s+or\s+\w+\s+is\s+None/g,
      ]
    : [
        /expect\s*\(\s*true\s*\)\s*\.toBe\s*\(\s*true\s*\)/g,
        /expect\s*\(\s*1\s*\)\s*\.toBe\s*\(\s*1\s*\)/g,
        /expect\s*\(\s*result\s*!==\s*undefined\s*\|\|\s*result\s*===\s*undefined\s*\)/g,
      ];

  let tautologyCount = 0;
  for (const pat of tautologyPatterns) {
    const m = content.match(pat);
    if (m) tautologyCount += m.length;
  }

  const meaningfulAssertions = Math.max(0, assertionMatches.length - tautologyCount);
  const hasNegativeOrBoundary =
    /\b(400|404|409|422|BadRequest|NotFound|rejects|toThrow|pytest\.raises|invalid|empty|boundary|overflow|limit|exceed|negative|missing|malformed)\b/i.test(
      content
    );
  const hasAuthOrRbac =
    /\b(401|403|Forbidden|Unauthorized|x-test-role|X-API-Key|x-draft-token|tester|rbac|permission|unauthorized)\b/i.test(
      content
    );
  const hasMockVerification =
    /\b(toHaveBeenCalled|mockResolvedValue|mockRejectedValue|monkeypatch|MagicMock|AsyncMock|assert_called|called_with)\b/.test(
      content
    );
  const hasOnlySmokeStatus = isPy
    ? /status_code\s*<\s*500/.test(content) &&
      !/status_code\s*==\s*20[012]|\.json\(\)/.test(content)
    : /toBeLessThan\s*\(\s*500\s*\)/.test(content) &&
      !/\.toBe\s*\(\s*20[012]\s*\)|\.toEqual\s*\(|\.toMatchObject\s*\(|\.toHaveProperty\s*\(/.test(content);

  let score = 0;
  if (testCount >= 1) score += 20;
  if (testCount >= 3) score += 10;
  if (meaningfulAssertions >= testCount && testCount > 0) score += 25;
  else if (meaningfulAssertions > 0) score += 12;

  if (hasNegativeOrBoundary) score += 20;
  if (hasAuthOrRbac) score += 10;
  if (hasMockVerification) score += 15;
  if (hasOnlySmokeStatus) {
    score -= 10;
    warnings.push('Only checks < 500 status without asserting specific 2xx payload/properties');
  }
  if (tautologyCount > 0) {
    score -= Math.min(25, tautologyCount * 10);
    warnings.push(`Contains ${tautologyCount} tautological/placeholder assertion(s)`);
  }
  if (testCount === 0) warnings.push('No test cases found');
  if (!hasNegativeOrBoundary) warnings.push('Missing negative, boundary, or validation failure tests');

  score = Math.max(0, Math.min(100, score));
  const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'D';

  return {
    score,
    grade,
    testCount,
    meaningfulAssertions,
    tautologyCount,
    hasNegativeOrBoundary,
    hasAuthOrRbac,
    hasMockVerification,
    warnings,
  };
}
