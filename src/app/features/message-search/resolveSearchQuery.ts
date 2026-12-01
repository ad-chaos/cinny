import { MatrixClient } from 'matrix-js-sdk';
import { getMxIdLocalPart } from '../../utils/matrix';
import { SearchQuery, isEverywhere } from './searchQuery';

export type ResolvedSearchQuery = {
  /** `in:all` was given: search every joined room rather than the current space. */
  global: boolean;
  /** Rooms named by `in:`; undefined when the query has no `in:`. */
  rooms?: string[];
  /** Users named by `from:`; undefined when the query has no `from:`. */
  senders?: string[];
  errors: string[];
};

const lower = (str: string) => str.toLocaleLowerCase();

/**
 * Finds joined rooms matching an `in:` value: a room id, an alias,
 * or a room name (case-insensitive, with or without a leading `#`).
 */
const resolveRoom = (mx: MatrixClient, joinedRooms: string[], value: string): string[] => {
  if (value.startsWith('!')) return joinedRooms.includes(value) ? [value] : [];

  const rooms = joinedRooms.map((roomId) => mx.getRoom(roomId)).filter((room) => !!room);
  if (value.startsWith('#') && value.includes(':')) {
    return rooms
      .filter((room) => room.getCanonicalAlias() === value || room.getAltAliases().includes(value))
      .map((room) => room.roomId);
  }

  const name = lower(value.replace(/^#/, ''));
  return rooms.filter((room) => lower(room.name) === name).map((room) => room.roomId);
};

/**
 * Finds users matching a `from:` value: a full user id is used as is; otherwise the value is
 * matched against the username or display name of members of `scopeRooms` whose membership
 * is loaded (members are lazy-loaded, so a full user id is the reliable form).
 */
const resolveUser = (mx: MatrixClient, scopeRooms: string[], value: string): string[] => {
  if (value.startsWith('@') && value.includes(':')) return [value];

  const name = lower(value.replace(/^@/, ''));
  const userIds = new Set<string>();
  scopeRooms.forEach((roomId) => {
    mx.getRoom(roomId)
      ?.getMembers()
      .forEach((member) => {
        if (
          lower(getMxIdLocalPart(member.userId) ?? '') === name ||
          lower(member.rawDisplayName ?? '') === name
        ) {
          userIds.add(member.userId);
        }
      });
  });
  return Array.from(userIds);
};

/** Turns the `in:` and `from:` values of a query into room and user ids. */
export const resolveSearchQuery = (
  mx: MatrixClient,
  query: SearchQuery,
  joinedRooms: string[],
  scopeRooms: string[]
): ResolvedSearchQuery => {
  const resolved: ResolvedSearchQuery = {
    global: query.in.some(isEverywhere),
    errors: [],
  };

  const roomValues = query.in.filter((value) => !isEverywhere(value));
  if (roomValues.length > 0) {
    const rooms = new Set<string>();
    roomValues.forEach((value) => {
      const found = resolveRoom(mx, joinedRooms, value);
      if (found.length === 0) resolved.errors.push(`No joined room matches "in:${value}".`);
      found.forEach((roomId) => rooms.add(roomId));
    });
    resolved.rooms = Array.from(rooms);
  }

  if (query.from.length > 0) {
    const senders = new Set<string>();
    const userScope = resolved.rooms ?? scopeRooms;
    query.from.forEach((value) => {
      const found = resolveUser(mx, userScope, value);
      if (found.length === 0) {
        resolved.errors.push(
          `No member matches "from:${value}". Try their full user id, like @name:server.`
        );
      }
      found.forEach((userId) => senders.add(userId));
    });
    resolved.senders = Array.from(senders);
  }

  return resolved;
};
