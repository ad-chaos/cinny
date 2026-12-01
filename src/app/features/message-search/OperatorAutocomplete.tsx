import React from 'react';
import { Avatar, Header, Icon, Icons, Menu, MenuItem, Text, config } from 'folds';
import { JoinRule } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useMediaAuthentication } from '../../hooks/useMediaAuthentication';
import { RoomAvatar, RoomIcon } from '../../components/room-avatar';
import { UserAvatar } from '../../components/user-avatar';
import { getMxIdLocalPart, mxcUrlToHttp } from '../../utils/matrix';
import { getRoomAvatarUrl } from '../../utils/room';
import { OperatorSuggestion } from './useOperatorSuggestions';

type OperatorAutocompleteProps = {
  title: string;
  suggestions: OperatorSuggestion[];
  activeIndex: number;
  onSelect: (suggestion: OperatorSuggestion) => void;
  onHover: (index: number) => void;
};

/**
 * Suggestions for the `in:` / `from:` operator being typed into the search input,
 * laid out like the composer's mention autocomplete.
 */
export function OperatorAutocomplete({
  title,
  suggestions,
  activeIndex,
  onSelect,
  onHover,
}: OperatorAutocompleteProps) {
  const mx = useMatrixClient();
  const useAuthentication = useMediaAuthentication();

  return (
    <Menu
      role="listbox"
      style={{
        position: 'absolute',
        top: `calc(100% + ${config.space.S100})`,
        left: 0,
        right: 0,
        zIndex: config.zIndex.Max,
      }}
    >
      <Header size="400" style={{ padding: `0 ${config.space.S300}` }}>
        <Text size="L400">{title}</Text>
      </Header>
      <div style={{ padding: config.space.S200, paddingTop: 0 }}>
        {suggestions.map((suggestion, index) => {
          let name: string;
          let detail: string;
          let avatar: React.ReactNode;
          if (suggestion.kind === 'all') {
            name = 'Everywhere';
            detail = 'All joined rooms';
            avatar = <Icon size="100" src={Icons.Globe} />;
          } else if (suggestion.kind === 'room') {
            const room = mx.getRoom(suggestion.id);
            name = room?.name ?? suggestion.id;
            detail = room?.getCanonicalAlias() ?? '';
            avatar = (
              <RoomAvatar
                roomId={suggestion.id}
                src={room ? getRoomAvatarUrl(mx, room, 32, useAuthentication) : undefined}
                alt={name}
                renderFallback={() => (
                  <RoomIcon
                    size="50"
                    joinRule={room?.getJoinRule() ?? JoinRule.Restricted}
                    roomType={room?.getType()}
                    filled
                  />
                )}
              />
            );
          } else {
            const { member } = suggestion;
            name =
              member.rawDisplayName && member.rawDisplayName !== member.userId
                ? member.rawDisplayName
                : getMxIdLocalPart(member.userId) ?? member.userId;
            detail = member.userId;
            const avatarMxc = member.getMxcAvatarUrl();
            avatar = (
              <UserAvatar
                userId={member.userId}
                src={
                  avatarMxc
                    ? mxcUrlToHttp(mx, avatarMxc, useAuthentication, 32, 32, 'crop') ?? undefined
                    : undefined
                }
                alt={name}
                renderFallback={() => <Icon size="50" src={Icons.User} filled />}
              />
            );
          }

          const active = index === activeIndex;
          return (
            <MenuItem
              key={suggestion.id}
              as="button"
              type="button"
              role="option"
              aria-selected={active}
              variant={active ? 'SurfaceVariant' : 'Surface'}
              radii="300"
              // Keep focus in the search input while picking with the mouse.
              onMouseDown={(evt) => evt.preventDefault()}
              onMouseEnter={() => onHover(index)}
              onClick={() => onSelect(suggestion)}
              before={<Avatar size="200">{avatar}</Avatar>}
              after={
                <Text size="T200" priority="300" truncate>
                  {detail}
                </Text>
              }
            >
              <Text style={{ flexGrow: 1 }} size="B400" truncate>
                {name}
              </Text>
            </MenuItem>
          );
        })}
      </div>
    </Menu>
  );
}
