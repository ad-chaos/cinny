import React from 'react';
import { Box, Chip, Icon, Icons, Text, config } from 'folds';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { ContainerColor } from '../../styles/ContainerColor.css';
import { timeDayMonYear } from '../../utils/time';
import { getRoomIconSrc } from '../../utils/room';
import { getMxIdLocalPart } from '../../utils/matrix';
import { SearchOperator, isEverywhere, parseSearchDate } from './searchQuery';

type OperatorChipProps = {
  operator: SearchOperator;
  /** Rooms resolved from `in:` values. */
  rooms?: string[];
  dateFormatString: string;
  onRemove: (operator: SearchOperator) => void;
};

/**
 * One search operator (`in:`, `from:`, `before:`, `after:`) shown as a chip inside the
 * search input; clicking it removes the operator. Invalid operators are shown in red.
 */
export function OperatorChip({ operator, rooms, dateFormatString, onRemove }: OperatorChipProps) {
  const mx = useMatrixClient();
  const { key, value } = operator;

  let icon = Icons.Clock;
  let label = value;
  if (key === 'in' && isEverywhere(value)) {
    icon = Icons.Globe;
    label = 'Everywhere';
  } else if (key === 'in') {
    const name = value.replace(/^#/, '').toLocaleLowerCase();
    const room = rooms
      ?.map((roomId) => mx.getRoom(roomId))
      .find(
        (r) =>
          r &&
          (r.roomId === value ||
            r.getCanonicalAlias() === value ||
            r.name.toLocaleLowerCase() === name)
      );
    icon = room ? getRoomIconSrc(Icons, room.getType(), room.getJoinRule()) : Icons.Hash;
    label = room?.name ?? value;
  } else if (key === 'from') {
    icon = Icons.User;
    label = value.startsWith('@') ? getMxIdLocalPart(value) ?? value : value;
  } else {
    const typed = parseSearchDate(value);
    const date = typed ? timeDayMonYear(typed.getTime(), dateFormatString) : value;
    label = key === 'before' ? `Before ${date}` : `After ${date}`;
  }

  return (
    <Chip
      type="button"
      variant={operator.error ? 'Critical' : 'Success'}
      radii="Pill"
      onClick={() => onRemove(operator)}
      // Keep focus in the search input.
      onMouseDown={(evt) => evt.preventDefault()}
      before={<Icon size="50" src={icon} />}
      after={<Icon size="50" src={Icons.Cross} />}
      aria-label={`Remove ${operator.raw}`}
      title={operator.error ?? operator.raw}
    >
      <Text size="T200">{label}</Text>
    </Chip>
  );
}

type SearchQueryNoticesProps = {
  errors: string[];
  /** Unencrypted rooms are in scope but the query has no keywords to search them with. */
  serverNeedsKeyword: boolean;
};

/** Problems with the search operators, shown like the other search notices. */
export function SearchQueryNotices({ errors, serverNeedsKeyword }: SearchQueryNoticesProps) {
  const notices = serverNeedsKeyword
    ? [...errors, 'Unencrypted rooms can only be searched with a keyword.']
    : errors;
  if (notices.length === 0) return null;

  return (
    <Box direction="Column" gap="200">
      {notices.map((notice) => (
        <Box
          key={notice}
          className={ContainerColor({ variant: 'Warning' })}
          style={{ padding: config.space.S300, borderRadius: config.radii.R400 }}
          alignItems="Center"
          gap="200"
        >
          <Icon size="200" src={Icons.Info} />
          <Text size="T300">{notice}</Text>
        </Box>
      ))}
    </Box>
  );
}
