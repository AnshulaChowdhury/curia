// A dropdown that narrows as you type. A choice is made only on purpose, with Enter on the highlighted option or a click
// on one: typing, Tab, Escape and clicking away leave the value as it was.
//
// The list is drawn on the page itself, not inside the box's surroundings, so a scrolling table cannot cut it off.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface SelectOption { id: string; name: string }

const LIST_HEIGHT = 260;
const GAP = 4;

/** The options whose names contain what was typed, ignoring case and accents. */
export function matching(options: SelectOption[], typed: string): SelectOption[] {
  const plain = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
  const wanted = plain(typed);
  return wanted ? options.filter(o => plain(o.name).includes(wanted)) : options;
}

type Place = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

/** Below the box, or above it when there is more room there. */
export function placeList(box: { top: number; bottom: number; left: number; width: number }, viewHeight: number): Place {
  const below = viewHeight - box.bottom - 2 * GAP;
  const above = box.top - 2 * GAP;
  const side = { left: box.left, width: box.width };
  return below >= Math.min(LIST_HEIGHT, above)
    ? { ...side, top: box.bottom + GAP, maxHeight: Math.min(LIST_HEIGHT, below) }
    : { ...side, bottom: viewHeight - box.top + GAP, maxHeight: Math.min(LIST_HEIGHT, above) };
}

export function SearchSelect({ options, value, shown, placeholder, name, className, disabled = false, empty, onChoose }: {
  options: SelectOption[];
  /** The chosen option's id, if any. */
  value: string | null;
  /** What the box reads when nothing is being typed: usually the chosen option's name. */
  shown: string;
  placeholder: string;
  /** What the box is called by assistive technology. */
  name: string;
  className: string;
  disabled?: boolean;
  /** Said when nothing matches. */
  empty: string;
  onChoose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<string | null>(null); // null: nothing typed since opening
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<Place | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const found = matching(options, typed ?? '');
  const highlighted = found[Math.min(active, found.length - 1)];
  const optionId = (o: SelectOption) => `${id}-${o.id}`;
  const showing = open && !disabled;

  const close = useCallback(() => { setOpen(false); setTyped(null); }, []);
  const show = () => {
    if (disabled || open) return;
    setOpen(true);
    setActive(Math.max(0, options.findIndex(o => o.id === value)));
  };
  const choose = (o: SelectOption) => {
    close();
    if (o.id !== value) onChoose(o.id);
  };

  // The list follows the box while the page scrolls or resizes, as when a phone's keyboard opens.
  useLayoutEffect(() => {
    if (!showing) return;
    const follow = () => { if (input.current) setPlace(placeList(input.current.getBoundingClientRect(), window.innerHeight)); };
    follow();
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => { window.removeEventListener('scroll', follow, true); window.removeEventListener('resize', follow); };
  }, [showing]);
  const highlightedId = highlighted ? optionId(highlighted) : undefined;
  useEffect(() => {
    // Only the list scrolls: scrollIntoView could move the page with it.
    const box = list.current;
    const item = highlightedId ? document.getElementById(highlightedId) : null;
    if (!box || !item) return;
    if (item.offsetTop < box.scrollTop) box.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = item.offsetTop + item.offsetHeight - box.clientHeight;
  }, [highlightedId, place]);

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return; // Enter is confirming a character still being composed
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return show();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(a => Math.min(Math.max(Math.min(a, found.length - 1) + step, 0), Math.max(found.length - 1, 0)));
    } else if (e.key === 'Enter' && open) {
      e.preventDefault();
      if (highlighted) choose(highlighted);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      close();
    }
  }

  return (
    <>
      {/* The wrapper draws the arrow that says this box has a list. */}
      <span className="bud-combo">
        <input
          ref={input}
          className={className}
          type="text"
          role="combobox"
          aria-label={name}
          aria-autocomplete="list"
          aria-expanded={showing}
          aria-controls={showing ? `${id}-list` : undefined}
          aria-activedescendant={showing && highlighted ? optionId(highlighted) : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          disabled={disabled}
          value={showing && typed !== null ? typed : shown}
          onFocus={e => e.currentTarget.select()}
          onClick={e => { e.currentTarget.select(); show(); }}
          onChange={e => { setOpen(true); setTyped(e.target.value); setActive(0); }}
          onKeyDown={onKeyDown}
          onBlur={close}
        />
      </span>
      {showing && place && createPortal(
        // Keeping the pointer's press from moving focus leaves the list open until the click lands.
        <ul ref={list} id={`${id}-list`} role="listbox" aria-label={name} className="bud-options" style={place} onMouseDown={e => e.preventDefault()}>
          {found.map(o => (
            <li key={o.id} id={optionId(o)} role="option" aria-selected={o.id === value} className={o === highlighted ? 'is-active' : undefined}
              onMouseEnter={() => setActive(found.indexOf(o))} onClick={() => choose(o)}>{o.name}</li>
          ))}
          {found.length === 0 && <li role="presentation" className="bud-options-none"><span role="status">{empty}</span></li>}
        </ul>,
        document.body,
      )}
    </>
  );
}
