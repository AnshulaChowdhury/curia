// html-text.ts — a Word document's HTML (from mammoth) as plain text that keeps its shape: headings become "#" lines,
// list items "- " lines, table rows cells joined by " | ". The structure is what lets an agent find a plan's sections
// ("Core values", "Rocks") and its tables of figures. Runs in the converter frame; the server cleans the result again.

const HEADING = /^H([1-6])$/;

/** Plain text from HTML, using the given parser (the browser's DOMParser in the frame, happy-dom's in tests). */
export function htmlToText(html: string, parser: Pick<DOMParser, 'parseFromString'>): string {
  const doc = parser.parseFromString(html, 'text/html');
  const lines: string[] = [];
  const inline = (node: Node): string => (node.textContent ?? '').replace(/\s+/g, ' ').trim();

  const isList = (n: Node): n is Element => n.nodeType === 1 && ['UL', 'OL'].includes((n as Element).tagName.toUpperCase());
  /** A list's items, numbered or dashed; a list inside an item follows it, indented. */
  const list = (node: Element, depth: number): void => {
    const numbered = node.tagName.toUpperCase() === 'OL';
    let n = 0;
    for (const item of Array.from(node.children)) {
      if (item.tagName.toUpperCase() !== 'LI') continue;
      n += 1;
      const text = Array.from(item.childNodes).filter(c => !isList(c)).map(inline).filter(Boolean).join(' ');
      if (text) lines.push(`${'  '.repeat(depth)}${numbered ? `${n}.` : '-'} ${text}`);
      for (const nested of Array.from(item.children)) if (isList(nested)) list(nested, depth + 1);
    }
  };

  const walk = (node: Element, depth: number): void => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toUpperCase();
      const heading = HEADING.exec(tag);
      if (heading) {
        const text = inline(child);
        if (text) lines.push('', `${'#'.repeat(Number(heading[1]))} ${text}`, '');
      } else if (tag === 'P') {
        const text = inline(child);
        if (text) lines.push(text);
      } else if (tag === 'UL' || tag === 'OL') {
        list(child, depth);
      } else if (tag === 'TABLE') {
        lines.push('');
        for (const row of Array.from(child.querySelectorAll('tr'))) {
          const cells = Array.from(row.children).filter(c => ['TD', 'TH'].includes(c.tagName.toUpperCase())).map(inline);
          if (cells.some(Boolean)) lines.push(`| ${cells.join(' | ')} |`);
        }
        lines.push('');
      } else if (tag === 'LI') {
        // Handled by its list above.
      } else {
        walk(child, depth);
      }
    }
  };
  walk(doc.body, 0);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
