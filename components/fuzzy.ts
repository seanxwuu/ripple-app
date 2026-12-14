// Search that forgives typos and half-typed words: every word asked for has to be found, as part of
// a word or within a letter or two of one. The score is higher the more exact the matches are.
const near = (a: string, b: string) => {
  if (Math.abs(a.length - b.length) > 2) return false;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) { const keep = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1)); last = keep; }
  }
  return row[b.length] <= (a.length >= 7 ? 2 : 1);
};

export function fuzzy(query: string, hay: string): number {
  const text = hay.toLowerCase();
  const words = text.split(/[^a-z0-9]+/).filter(Boolean);
  let score = 0;
  for (const token of query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    if (text.includes(token)) score += 2;
    else if (token.length >= 4 && words.some((w) => near(token, w) || near(token, w.slice(0, token.length)))) score += 1;
    else return 0;
  }
  return score;
}
