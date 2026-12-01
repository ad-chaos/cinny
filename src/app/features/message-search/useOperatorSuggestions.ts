import { useEffect, useMemo, useState } from 'react';
import { MatrixClient, RoomMember } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { getMxIdLocalPart } from '../../utils/matrix';
import { getMemberSearchStr } from '../../utils/room';
import { normalize } from '../../utils/AsyncSearch';
import { Membership } from '../../../types/matrix/room';

/** An `in:` or `from:` operator being typed at the cursor. */
export type OperatorToken = {
  key: 'in' | 'from';
  /** What has been typed after the colon so far. */
  text: string;
  /** Where the operator starts and ends in the input value. */
  start: number;
  end: number;
};

export type OperatorSuggestion =
  | { kind: 'all'; id: string; insert: string }
  | { kind: 'room'; id: string; insert: string }
  | { kind: 'user'; id: string; insert: string; member: RoomMember };

/** Suggestions shown at most. */
const LIMIT = 8;
/** Member lists are loaded for at most this many rooms in scope (one request each). */
const MEMBER_ROOMS_LIMIT = 20;

/** Finds the `in:` / `from:` operator the cursor is in, if any. */
export const getOperatorToken = (value: string, caret: number): OperatorToken | undefined => {
  const before = value.slice(0, caret);
  const match = before.match(/(^|\s)(in|from):"?([^\s"]*)$/i);
  if (!match) return undefined;
  const start = caret - (match[0].length - match[1].length);
  const rest = value.slice(caret).match(/^\S*/)?.[0] ?? '';
  return {
    key: match[2].toLowerCase() as OperatorToken['key'],
    text: match[3],
    start,
    end: caret + rest.length,
  };
};

const quote = (value: string) => (/\s/.test(value) ? `"${value}"` : value);

/** The shortest way to refer to a room that `in:` resolves to exactly that room. */
export const roomInsertValue = (
  mx: MatrixClient,
  roomId: string,
  joinedRooms: string[]
): string => {
  const room = mx.getRoom(roomId);
  if (!room) return roomId;
  const name = room.name.toLocaleLowerCase();
  const sameName = joinedRooms.filter(
    (rId) => mx.getRoom(rId)?.name.toLocaleLowerCase() === name
  ).length;
  if (sameName === 1 && !room.name.includes('"')) return quote(room.name);
  return room.getCanonicalAlias() ?? roomId;
};

const rank = (candidates: string[], query: string): number => {
  if (!query) return 0;
  const strs = candidates.map((str) => normalize(str));
  if (strs.some((str) => str.startsWith(query))) return 2;
  if (strs.some((str) => str.includes(query))) return 1;
  return -1;
};

const mxIdToName = (userId: string) => getMxIdLocalPart(userId) ?? userId;

/**
 * Suggests rooms for `in:` and people for `from:` while an operator is being typed.
 * People come from the member lists of the rooms in scope, which are loaded on demand.
 */
export const useOperatorSuggestions = (
  token: OperatorToken | undefined,
  joinedRooms: string[],
  scopeRooms: string[]
): OperatorSuggestion[] => {
  const mx = useMatrixClient();
  const [membersLoaded, setMembersLoaded] = useState(0);
  const wantsMembers = token?.key === 'from';

  useEffect(() => {
    if (!wantsMembers) return undefined;
    let disposed = false;
    Promise.all(
      scopeRooms
        .slice(0, MEMBER_ROOMS_LIMIT)
        .map((roomId) => mx.getRoom(roomId)?.loadMembersIfNeeded())
    ).then(() => {
      if (!disposed) setMembersLoaded((count) => count + 1);
    });
    return () => {
      disposed = true;
    };
  }, [mx, wantsMembers, scopeRooms]);

  return useMemo(() => {
    if (!token) return [];
    const query = normalize(token.text);

    if (token.key === 'in') {
      const everywhere: OperatorSuggestion[] =
        rank(['all', 'everywhere'], query) >= 0
          ? [{ kind: 'all', id: 'in:all', insert: 'in:all' }]
          : [];
      const roomSuggestions: OperatorSuggestion[] = joinedRooms
        .map((roomId) => {
          const room = mx.getRoom(roomId);
          const names = room ? [room.name, room.getCanonicalAlias() ?? ''] : [roomId];
          return { roomId, score: rank(names, query) };
        })
        .filter(({ score }) => score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, LIMIT)
        .map(({ roomId }) => ({
          kind: 'room' as const,
          id: roomId,
          insert: `in:${roomInsertValue(mx, roomId, joinedRooms)}`,
        }));
      return [...everywhere, ...roomSuggestions].slice(0, LIMIT);
    }

    const members = new Map<string, RoomMember>();
    scopeRooms.forEach((roomId) =>
      mx
        .getRoom(roomId)
        ?.getMembers()
        .forEach((member) => {
          if (member.membership === Membership.Join && !members.has(member.userId)) {
            members.set(member.userId, member);
          }
        })
    );
    return Array.from(members.values())
      .map((member) => ({
        member,
        score: rank([...getMemberSearchStr(member, token.text, mxIdToName), member.userId], query),
      }))
      .filter(({ score }) => score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, LIMIT)
      .map(({ member }) => ({
        kind: 'user' as const,
        id: member.userId,
        insert: `from:${member.userId}`,
        member,
      }));
    // membersLoaded re-runs this once member lists arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mx, token, joinedRooms, scopeRooms, membersLoaded]);
};
