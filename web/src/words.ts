/** The lines of what was said that hold each word or phrase, as crm.matched in the database finds them. */
export function matched(said: string | null | undefined, words: string[] | null | undefined): { word: string; lines: string[] }[] {
  const lines = (said ?? '').split(/\n+|(?<=[.!?])\s+/);
  return (words ?? []).map((word) => {
    // from the start of a word, so "price" finds "prices" and "art" does not find "start"
    const re = new RegExp((/^[\p{L}\p{N}]/u.test(word) ? '(?<![\\p{L}\\p{N}_])' : '') + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
    return { word, lines: lines.filter((l) => re.test(l)).slice(0, 5).map((l) => l.slice(0, 300)) };
  });
}
