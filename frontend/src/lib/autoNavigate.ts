/**
 * Finishing a recording opens the saved meeting, but only if the person is still where they
 * pressed Stop. Saving and summarising take a while; someone who has moved on (into Settings, to
 * another meeting) is not pulled back (the owner's report, 2026-12-02). The "View Meeting" button
 * in the toast stays for anyone who wants it.
 */
export interface Place {
  pathname: string;
  search: string;
}

export const currentPlace = (): Place =>
  typeof window === 'undefined' ? { pathname: '', search: '' } : { pathname: window.location.pathname, search: window.location.search };

/** Where the person is now is where they were when they pressed Stop. */
export function stillThere(then: Place, now: Place = currentPlace()): boolean {
  return then.pathname === now.pathname && then.search === now.search;
}
