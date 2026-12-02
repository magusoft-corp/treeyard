export function renderTemplate(text: string, vars: Record<string, string>, source = 'template'): string {
  const missing = new Set<string>();
  const out = text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_, name: string) => {
    if (!(name in vars)) {
      missing.add(name);
      return '';
    }
    return vars[name];
  });
  if (missing.size) throw new Error(`${source} uses unknown variables: ${[...missing].join(', ')}`);
  return out;
}
