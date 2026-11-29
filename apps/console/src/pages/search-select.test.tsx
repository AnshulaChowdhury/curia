// @vitest-environment happy-dom
// The searchable dropdown used as a person uses it: by keyboard and by pointer.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SearchSelect, matching, placeList } from './SearchSelect.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const options = ['Groceries', 'Subscriptions', 'Transit', 'Épicerie fine', '<i>Odd</i>'].map((name, i) => ({ id: `c${i}`, name }));

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

function show(over: Partial<Parameters<typeof SearchSelect>[0]> = {}) {
  const onChoose = vi.fn();
  const props = { options, value: 'c1', shown: 'Subscriptions', placeholder: 'Choose…', name: 'Category', className: 'x', empty: 'No category matches', onChoose, ...over };
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<SearchSelect {...props} />));
  const input = host.querySelector('input')!;
  const listed = () => [...document.querySelectorAll('[role="option"]')].map(o => o.textContent);
  const active = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.textContent;
  const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
  const key = (k: string) => act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
  const type = (text: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const rerender = (next: Partial<Parameters<typeof SearchSelect>[0]>) => act(() => root!.render(<SearchSelect {...props} {...next} />));
  return { host, input, onChoose, listed, active, click, key, type, rerender };
}

describe('SearchSelect', () => {
  it('opens the full list on a click, outside its surroundings, with the current choice highlighted', () => {
    const { host, input, listed, active, click } = show();
    expect(listed()).toEqual([]);
    click(input);
    expect(listed()).toEqual(options.map(o => o.name));
    expect(host.querySelector('ul')).toBeNull();
    expect(document.querySelector('body > ul[role="listbox"]')).not.toBeNull();
    expect(document.querySelector('i')).toBeNull();
    expect([active(), input.getAttribute('aria-expanded'), input.value]).toEqual(['Subscriptions', 'true', 'Subscriptions']);
  });

  it('narrows to any part of a name, whatever the case, and chooses with Enter', () => {
    const { input, listed, key, type, onChoose } = show({ value: null, shown: '' });
    type('RAN');
    expect(listed()).toEqual(['Transit']);
    key('Enter');
    expect(onChoose).toHaveBeenCalledWith('c2');
    expect([listed(), input.getAttribute('aria-expanded')]).toEqual([[], 'false']);
  });

  it('moves with the arrow keys, stopping at the ends', () => {
    const { active, key, onChoose } = show({ value: null, shown: '' });
    key('ArrowDown');
    expect(active()).toBe('Groceries');
    key('ArrowUp');
    expect(active()).toBe('Groceries');
    for (let i = 0; i < 9; i++) key('ArrowDown');
    expect(active()).toBe('<i>Odd</i>');
    key('ArrowUp');
    key('Enter');
    expect(onChoose).toHaveBeenCalledWith('c3');
  });

  it('chooses an option clicked', () => {
    const { input, click, onChoose } = show();
    click(input);
    click([...document.querySelectorAll('[role="option"]')][0]!);
    expect(onChoose).toHaveBeenCalledWith('c0');
  });

  it('changes nothing on Escape, Tab or clicking away, and puts the current name back', () => {
    for (const leave of ['Escape', 'blur'] as const) {
      const { input, key, type, listed, onChoose } = show();
      act(() => input.focus());
      type('gro');
      expect(input.value).toBe('gro');
      if (leave === 'Escape') key('Escape');
      else act(() => input.blur());
      expect([input.value, listed(), onChoose.mock.calls.length]).toEqual(['Subscriptions', [], 0]);
      act(() => root!.unmount()); root = null; document.body.innerHTML = '';
    }
  });

  it('says when nothing matches, and Enter then does nothing', () => {
    const { listed, key, type, onChoose } = show();
    type('zzz');
    expect(listed()).toEqual([]);
    expect(document.querySelector('[role="status"]')!.textContent).toBe('No category matches');
    key('Enter');
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('does not report choosing what is already chosen', () => {
    const { input, click, key, onChoose } = show();
    click(input);
    key('Enter');
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('shows no list while disabled', () => {
    const { input, click, listed, rerender } = show();
    click(input);
    rerender({ disabled: true });
    expect([listed(), input.disabled]).toEqual([[], true]);
  });
});

describe('matching and placing', () => {
  it('ignores accents', () => {
    expect(matching(options, 'epic').map(o => o.name)).toEqual(['Épicerie fine']);
    expect(matching(options, '  ')).toBe(options);
  });
  it('opens below when there is room, and above near the bottom of the window', () => {
    expect(placeList({ top: 100, bottom: 134, left: 10, width: 200 }, 800)).toEqual({ left: 10, width: 200, top: 138, maxHeight: 260 });
    expect(placeList({ top: 700, bottom: 734, left: 10, width: 200 }, 800)).toEqual({ left: 10, width: 200, bottom: 104, maxHeight: 260 });
    // Cramped both ways: whichever side has more, no taller than it.
    expect(placeList({ top: 60, bottom: 94, left: 0, width: 100 }, 250)).toMatchObject({ top: 98, maxHeight: 148 });
  });
});
