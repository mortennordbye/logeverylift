/**
 * `href` with the invite query of the current page added: `token` (an admin
 * invite) and `ref` (a user's share link), trimmed, each only when set.
 * /welcome uses it for the language switch and the sign-up links.
 */
export function inviteHref(href: string, params: Pick<URLSearchParams, "get">): string {
  const [path, query = ""] = href.split("?");
  const q = new URLSearchParams(query);
  for (const key of ["token", "ref"]) {
    const value = params.get(key)?.trim();
    if (value) q.set(key, value);
  }
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
