import React, {
  ChangeEventHandler,
  FormEventHandler,
  KeyboardEventHandler,
  RefObject,
  SyntheticEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Box, Text, Input, Icon, Icons, Spinner, Chip, config } from 'folds';
import {
  OperatorSuggestion,
  OperatorToken,
  getOperatorToken,
  useOperatorSuggestions,
} from './useOperatorSuggestions';
import { OperatorAutocomplete } from './OperatorAutocomplete';
import { OperatorChip } from './SearchQuerySummary';
import { SearchOrderButton } from './SearchOrderButton';
import { SearchOperator, findOperators, parseSearchQuery } from './searchQuery';

/** Joins keywords and operator chips back into a search term. */
const composeTerm = (text: string, chips: SearchOperator[]): string =>
  [text.trim(), ...chips.map((chip) => chip.raw)].filter(Boolean).join(' ');

const collapseSpaces = (text: string) => text.replace(/\s{2,}/g, ' ').replace(/^\s+/, '');

/**
 * Moves operators that have been finished (followed by a space, cursor elsewhere)
 * out of the typed text and into chips.
 */
const extractFinishedOperators = (
  text: string,
  caret: number
): { text: string; caret: number; chips: SearchOperator[] } => {
  const finished = findOperators(text).filter(
    (op) =>
      !op.incomplete &&
      op.end < text.length &&
      /\s/.test(text[op.end]) &&
      !(caret >= op.start && caret <= op.end)
  );
  if (finished.length === 0) return { text, caret, chips: [] };

  let rest = text;
  let nextCaret = caret;
  // Remove from the end so earlier positions stay valid.
  [...finished].reverse().forEach((op) => {
    rest = rest.slice(0, op.start) + rest.slice(op.end + 1);
    if (op.end < caret) nextCaret -= op.end + 1 - op.start;
  });
  const chips = parseSearchQuery(finished.map((op) => op.raw).join(' ')).operators;
  const collapsed = collapseSpaces(rest);
  return {
    text: collapsed,
    caret: Math.max(0, Math.min(nextCaret - (rest.length - collapsed.length), collapsed.length)),
    chips,
  };
};

type SearchProps = {
  /** The search that is currently shown, as it appears in the URL. */
  term?: string;
  active?: boolean;
  loading?: boolean;
  searchInputRef: RefObject<HTMLInputElement>;
  onSearch: (term: string) => void;
  onReset: () => void;
  /** Rooms suggested for `in:`. */
  joinedRooms: string[];
  /** Rooms whose members are suggested for `from:`. */
  scopeRooms: string[];
  /** Rooms resolved from `in:`, for labelling chips. */
  resolvedRooms?: string[];
  dateFormatString: string;
  order?: string;
  onOrderChange: (order?: string) => void;
};

/**
 * The search box: keywords are typed as text, and operators (`in:`, `from:`, `before:`,
 * `after:`) turn into chips inside the box once finished or picked from the autocomplete.
 */
export function SearchInput({
  term,
  active,
  loading,
  searchInputRef,
  onSearch,
  onReset,
  joinedRooms,
  scopeRooms,
  resolvedRooms,
  dateFormatString,
  order,
  onOrderChange,
}: SearchProps) {
  const [text, setText] = useState('');
  const [chips, setChips] = useState<SearchOperator[]>([]);
  const [token, setToken] = useState<OperatorToken>();
  const [activeIndex, setActiveIndex] = useState(0);
  const suggestions = useOperatorSuggestions(token, joinedRooms, scopeRooms);
  const open = !!token && suggestions.length > 0;

  // Show the current search (e.g. after navigation) as keywords and chips.
  useEffect(() => {
    const query = parseSearchQuery(term ?? '');
    setText(query.text);
    setChips(query.operators);
  }, [term]);

  // Where to put the cursor once React has updated the input's value: applied right after
  // the render, so keys pressed next already see the new position.
  const pendingCaret = useRef<number>();
  const setCaret = (caret: number) => {
    pendingCaret.current = caret;
  };
  useLayoutEffect(() => {
    if (pendingCaret.current === undefined) return;
    searchInputRef.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = undefined;
  });

  // Track the operator under the cursor, for the autocomplete.
  const updateToken = (value: string, caret: number) => {
    const next = getOperatorToken(value, caret);
    setToken((prev) =>
      prev?.key === next?.key &&
      prev?.text === next?.text &&
      prev?.start === next?.start &&
      prev?.end === next?.end
        ? prev
        : next
    );
    if (next?.text !== token?.text || next?.key !== token?.key) setActiveIndex(0);
  };

  const handleChange: ChangeEventHandler<HTMLInputElement> = (evt) => {
    const { value } = evt.currentTarget;
    const caret = evt.currentTarget.selectionStart ?? value.length;
    const extracted = extractFinishedOperators(value, caret);
    setText(extracted.text);
    if (extracted.chips.length > 0) {
      setChips((prev) => [...prev, ...extracted.chips]);
      setCaret(extracted.caret);
    }
    updateToken(extracted.text, extracted.caret);
  };

  const handleSelectionChange = (evt: SyntheticEvent<HTMLInputElement>) => {
    const input = evt.currentTarget;
    updateToken(input.value, input.selectionStart ?? input.value.length);
  };

  const removeChip = (chip: SearchOperator) => {
    const nextChips = chips.filter((c) => c !== chip);
    setChips(nextChips);
    // Removing a filter from a search that is shown updates the results straight away.
    if (active) {
      const nextTerm = composeTerm(text, nextChips);
      if (nextTerm) onSearch(nextTerm);
      else onReset();
    }
  };

  const handleSelect = (suggestion: OperatorSuggestion) => {
    if (!token) return;
    const rest = collapseSpaces(`${text.slice(0, token.start)} ${text.slice(token.end)}`);
    setText(rest);
    setChips((prev) => [...prev, ...parseSearchQuery(suggestion.insert).operators]);
    setToken(undefined);
    setCaret(Math.min(token.start, rest.length));
  };

  const handleKeyDown: KeyboardEventHandler<HTMLInputElement> = (evt) => {
    const input = evt.currentTarget;
    // Backspace at the very start turns the last chip back into text for editing.
    if (
      evt.key === 'Backspace' &&
      input.selectionStart === 0 &&
      input.selectionEnd === 0 &&
      chips.length > 0
    ) {
      evt.preventDefault();
      const last = chips[chips.length - 1];
      setChips(chips.slice(0, -1));
      setText(text ? `${last.raw} ${text}` : last.raw);
      setCaret(last.raw.length);
      return;
    }

    if (!open) return;
    if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
      evt.preventDefault();
      const step = evt.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((index) => (index + step + suggestions.length) % suggestions.length);
    } else if (evt.key === 'Enter' || evt.key === 'Tab') {
      // Pick the suggestion instead of submitting the search or moving focus.
      evt.preventDefault();
      handleSelect(suggestions[Math.min(activeIndex, suggestions.length - 1)]);
    } else if (evt.key === 'Escape') {
      evt.preventDefault();
      setToken(undefined);
    }
  };

  const handleSearchSubmit: FormEventHandler<HTMLFormElement> = (evt) => {
    evt.preventDefault();
    const searchTerm = composeTerm(text, chips);
    if (searchTerm) {
      setToken(undefined);
      onSearch(searchTerm);
    }
  };

  const handleReset = () => {
    setText('');
    setChips([]);
    setToken(undefined);
    onReset();
  };

  return (
    <Box as="form" direction="Column" gap="100" onSubmit={handleSearchSubmit}>
      <span data-spacing-node />
      <Text size="L400">Search</Text>
      <Box style={{ position: 'relative' }} direction="Column">
        <Input
          ref={searchInputRef}
          style={{ paddingRight: config.space.S300, minWidth: 0 }}
          name="searchInput"
          autoFocus
          size="500"
          variant="Background"
          placeholder={
            chips.length > 0
              ? 'Search for keyword'
              : 'Search for keyword  ·  in: from: before:DD-MM-YYYY after:DD-MM-YYYY'
          }
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          value={text}
          onChange={handleChange}
          onSelect={handleSelectionChange}
          onKeyDown={handleKeyDown}
          onBlur={() => setToken(undefined)}
          before={
            <Box
              alignItems="Center"
              gap="100"
              shrink="No"
              style={{ maxWidth: '70%', overflowX: 'auto', scrollbarWidth: 'none' }}
            >
              <Box shrink="No" alignItems="Center">
                {active && loading ? (
                  <Spinner variant="Secondary" size="200" />
                ) : (
                  <Icon size="200" src={Icons.Search} />
                )}
              </Box>
              {chips.map((chip) => (
                <Box key={chip.raw} shrink="No">
                  <OperatorChip
                    operator={chip}
                    rooms={resolvedRooms}
                    dateFormatString={dateFormatString}
                    onRemove={removeChip}
                  />
                </Box>
              ))}
            </Box>
          }
          after={
            <Box alignItems="Center" gap="200" shrink="No">
              <SearchOrderButton order={order} onChange={onOrderChange} />
              {active ? (
                <Chip
                  key="resetButton"
                  type="reset"
                  variant="Secondary"
                  size="400"
                  radii="Pill"
                  outlined
                  after={<Icon size="50" src={Icons.Cross} />}
                  onClick={handleReset}
                >
                  <Text size="B300">Clear</Text>
                </Chip>
              ) : (
                <Chip type="submit" variant="Primary" size="400" radii="Pill" outlined>
                  <Text size="B300">Enter</Text>
                </Chip>
              )}
            </Box>
          }
        />
        {open && token && (
          <OperatorAutocomplete
            title={token.key === 'in' ? 'Rooms' : 'People'}
            suggestions={suggestions}
            activeIndex={activeIndex}
            onSelect={handleSelect}
            onHover={setActiveIndex}
          />
        )}
      </Box>
    </Box>
  );
}
