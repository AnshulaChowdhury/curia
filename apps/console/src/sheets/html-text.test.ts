// @vitest-environment happy-dom
// A Word document's text keeps its shape, so an agent can find a plan's sections and read its tables.
import { describe, it, expect } from 'vitest';
import { htmlToText } from './html-text.js';

const text = (html: string) => htmlToText(html, new DOMParser());

describe('htmlToText', () => {
  it('marks headings and keeps paragraphs as lines', () => {
    expect(text('<h1>Moonray plan</h1><p>We roast  coffee.</p><h2>Core values</h2><p>Care</p>')).toBe('# Moonray plan\n\nWe roast coffee.\n\n## Core values\n\nCare');
  });

  it('keeps lists, numbered or not, with nested lists indented and nothing repeated', () => {
    const html = '<ul><li>Open a <strong>second</strong> site<ul><li>Find a lease</li></ul></li><li>Hire a COO</li></ul><ol><li>One</li><li>Two</li></ol>';
    expect(text(html)).toBe('- Open a second site\n  - Find a lease\n- Hire a COO\n1. One\n2. Two');
  });

  it('turns a table of figures into rows of cells', () => {
    const html = '<table><tr><th>Year</th><th>Revenue</th></tr><tr><td>2027</td><td>$2.4M</td></tr><tr><td></td><td></td></tr></table>';
    expect(text(html)).toBe('| Year | Revenue |\n| 2027 | $2.4M |');
  });

  it('reads through wrappers it does not know', () => {
    expect(text('<div><section><p>Inside</p></section></div>')).toBe('Inside');
  });
});
