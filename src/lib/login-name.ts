// (2026-12-24) A staff member's name is also their login name. Accounts saved before then may still
// have a different login name: it is shown ("@login") only while it differs from the name.
export function separateLoginName(name: string | null | undefined, loginName: string | null | undefined): string | null {
  const login = loginName?.trim();
  if (!login) return null;
  return login.toLowerCase() === (name ?? "").trim().toLowerCase() ? null : login;
}
