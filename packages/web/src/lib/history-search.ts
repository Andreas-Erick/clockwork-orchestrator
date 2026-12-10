/**
 * Conversation search: every typed word must appear in the title, ignoring case and accents
 * ("cafe" finds "Café menu"). Word order doesn't matter, so "email landlord" finds "Landlord heating email".
 */
export function matchesQuery(title: string, query: string): boolean {
  const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const haystack = fold(title);
  return fold(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}
