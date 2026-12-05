/**
 * A reply that did not follow the agreed JSON shape is shown as the AI wrote it (parseFallback). Some replies end
 * with an inline "workflow: {...}" object meant for the app. It grants nothing; the display moves it out of the body
 * into a folded note so the user's answer is readable and nothing is hidden (SPEC §38.4).
 */
export function splitTrailingWorkflow(text: string): { body: string; extra: string | null } {
  // Seen in a real reply right after Japanese punctuation ("…ません。workflow: {…}"); not inside an ASCII word.
  const match = /(?<![A-Za-z0-9_])workflow\s*[:：]\s*(\{[\s\S]*\})\s*$/.exec(text);
  if (!match) return { body: text, extra: null };
  try {
    const value = JSON.parse(match[1]!);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { body: text, extra: null };
    const body = text.slice(0, match.index).trim();
    return body ? { body, extra: JSON.stringify(value, null, 2) } : { body: text, extra: null };
  } catch {
    return { body: text, extra: null };
  }
}
/**
 * SPEC §41.4: any AI reply (not only a format-fallback one) may end with control objects the app reads from the JSON
 * fields, written again into the Markdown body ("workflow: {…}", "roadmap: {…}", "agreement: {…}"). For display only,
 * trailing objects that parse as JSON objects are moved out of the body into a folded note; the saved body is unchanged.
 * Nothing is removed when the object is in the middle of the text, when it does not parse, or when no body would remain.
 */
export function splitTrailingControl(text: string): { body: string; extra: string | null } {
  let body = text;
  const extras: string[] = [];
  for (;;) {
    const starts = [...body.matchAll(/(?<![A-Za-z0-9_])(?:workflow|roadmap|agreement)\s*[:：]\s*(?=\{)/g)];
    let cut: { at: number; value: object } | null = null;
    for (let i = starts.length - 1; i >= 0 && !cut; i--) {
      const m = starts[i]!;
      const json = body.slice(m.index! + m[0].length).trim();
      try {
        const value = JSON.parse(json);
        if (value && typeof value === "object" && !Array.isArray(value)) cut = { at: m.index!, value };
      } catch { /* not the trailing object; an earlier keyword may start it */ }
      if (!cut) break; // only the last keyword can start a trailing object; anything else stays in the body
    }
    if (!cut) break;
    const rest = body.slice(0, cut.at).trim();
    if (!rest) break;
    extras.unshift(JSON.stringify(cut.value, null, 2));
    body = rest;
  }
  return extras.length ? { body, extra: extras.join("\n\n") } : { body: text, extra: null };
}
