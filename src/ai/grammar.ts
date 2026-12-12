// Free grammar/spell checking via the public LanguageTool API (no key needed).
export interface GrammarIssue {
  offset: number;
  length: number;
  message: string;
  replacements: string[];
  bad: string;
}

export async function checkGrammar(text: string, language = 'auto'): Promise<GrammarIssue[]> {
  if (!text.trim()) return [];
  const body = new URLSearchParams({ text, language });
  const r = await fetch('https://api.languagetool.org/v2/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!r.ok) throw new Error(`Grammar check failed (${r.status})`);
  const j = await r.json();
  return (j.matches ?? []).map((m: { offset: number; length: number; message: string; replacements: { value: string }[] }) => ({
    offset: m.offset,
    length: m.length,
    message: m.message,
    replacements: m.replacements.slice(0, 4).map((x) => x.value),
    bad: text.substr(m.offset, m.length),
  }));
}

/** Apply one replacement, returning the new text and how much later offsets shift. */
export function applyFix(text: string, issue: GrammarIssue, replacement: string) {
  return {
    text: text.slice(0, issue.offset) + replacement + text.slice(issue.offset + issue.length),
    delta: replacement.length - issue.length,
  };
}
