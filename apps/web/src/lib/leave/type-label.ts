/**
 * One name for each kind of leave on every screen: "Annual Leave", "Sick Leave", "Recovery Leave". The stored code is never shown raw
 * ("recovery", "comp day") and a stored comp-day code is the same thing as Recovery Leave. Display only: nothing here decides a balance.
 */
export function leaveTypeLabel(code: string): string {
  const plain = code.trim().replace(/_/g, " ").toLowerCase();
  if (plain === "recovery" || plain === "comp day" || plain === "comp" || plain === "recovery leave") return "Recovery Leave";
  const words = plain.endsWith(" leave") ? plain : `${plain} leave`;
  return words.replace(/\b\w/g, (c) => c.toUpperCase());
}
