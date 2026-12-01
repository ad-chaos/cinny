import { useCallback } from 'react';
import {
  Direction,
  IContextResponse,
  IEvent,
  IEventWithRoomId,
  IRoomEventFilter,
  MatrixClient,
  MatrixEvent,
  Method,
  RelationType,
} from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { MessageEvent } from '../../../types/matrix/room';
import { trimReplyFromBody } from '../../utils/room';
import { matchQuery, normalize } from '../../utils/AsyncSearch';
import { ResultGroup, ResultItem, SearchResult } from './useMessageSearch';
import { inDateRange } from './searchQuery';

/** Events requested per /messages call. */
const BATCH_SIZE = 100;
/** Stop a page once this many matches are found... */
const MATCH_LIMIT = 20;
/** ...or once this many events have been scanned and something was found... */
const SCAN_BUDGET = 500;
/**
 * ...or once this many events have been scanned with nothing found. Keeps going further
 * than SCAN_BUDGET so a page is rarely empty when matches lie further back in history.
 */
const EMPTY_SCAN_BUDGET = 3000;
/** ...or after this many requests (guards against long runs of filtered-out, empty chunks). */
const MAX_REQUESTS = 40;

type MessagesResponse = {
  chunk: IEvent[];
  start?: string;
  end?: string;
};

const getSearchScanFilter = (senders?: string[]): IRoomEventFilter => ({
  types: [MessageEvent.RoomMessage, MessageEvent.RoomMessageEncrypted],
  senders,
});

const getSearchableText = (event: IEvent): string | undefined => {
  if (event.type !== MessageEvent.RoomMessage) return undefined;
  const { content } = event;

  // Edits are matched through the original event, not the replacement event.
  if (content?.['m.relates_to']?.rel_type === RelationType.Replace) return undefined;

  const { body } = content ?? {};
  if (typeof body !== 'string') return undefined;
  return trimReplyFromBody(body);
};

export type RoomMessageScanParams = {
  /** Encrypted rooms to scan. */
  rooms: string[];
  /** Words to match; when empty, every message passing the other filters matches. */
  term?: string;
  senders?: string[];
  /** Only messages sent before this timestamp (ms, exclusive). */
  before?: number;
  /** Only messages sent at or after this timestamp (ms). */
  after?: number;
};

export type ScanOptions = {
  /** Make at most this many /messages requests (default MAX_REQUESTS). */
  maxRequests?: number;
};

/**
 * Finds a pagination token that continues backwards from just before `ts`,
 * so scanning with `before:` does not have to page through everything newer.
 * Returns undefined to start from the latest message instead.
 */
const getTokenBefore = async (
  mx: MatrixClient,
  roomId: string,
  ts: number
): Promise<string | undefined> => {
  try {
    // The first event at or after `ts`: paginating backwards from it yields only older events.
    const { event_id: eventId } = await mx.timestampToEvent(roomId, ts, Direction.Forward);
    const context = await mx.http.authedRequest<IContextResponse>(
      Method.Get,
      `/rooms/${encodeURIComponent(roomId)}/context/${encodeURIComponent(eventId)}`,
      { limit: '0' }
    );
    return context.start;
  } catch {
    // No event after `ts` (every message is older) or the server does not support the jump:
    // start from the latest message; the date filter still applies.
    return undefined;
  }
};

/** How far back a room has been scanned. */
type RoomScanState = {
  /** Pagination token to continue from; undefined before the first request. */
  from?: string;
  /** Timestamp of the oldest event reached so far (or the latest event, before scanning). */
  ts: number;
  /** The start of the room's history has been reached. */
  done?: boolean;
  /** Number of /messages requests made for this room so far. */
  fetches?: number;
  /** The starting point has been set up (relevant when jumping to a `before:` date). */
  started?: boolean;
};

/** Scan position for every room, serialized into the page token. */
type ScanCursor = Record<string, RoomScanState>;

/**
 * Picks the next room to scan, taking turns so every room gets an equal share of requests
 * (a busy room would otherwise starve quieter ones). Ties go to the room with newer messages.
 */
const pickNextRoom = (cursor: ScanCursor): string | undefined => {
  let next: string | undefined;
  Object.entries(cursor).forEach(([roomId, state]) => {
    if (state.done) return;
    if (next === undefined) {
      next = roomId;
      return;
    }
    const best = cursor[next];
    const fetches = state.fetches ?? 0;
    const bestFetches = best.fetches ?? 0;
    if (fetches < bestFetches || (fetches === bestFetches && state.ts > best.ts)) next = roomId;
  });
  return next;
};

/**
 * Searches encrypted rooms by paginating their history backwards, decrypting
 * each batch on the client and matching the decrypted text against the term.
 *
 * Rooms are scanned together, taking turns, so each room is searched equally far back
 * in terms of messages regardless of how busy the other rooms are.
 *
 * Each call scans one "page" of history and returns a token to continue from,
 * so it plugs into `useInfiniteQuery` the same way server-side search does.
 */
export const useRoomMessageScan = (params: RoomMessageScanParams) => {
  const mx = useMatrixClient();
  const { rooms, term, senders, before, after } = params;

  const scanMessages = useCallback(
    async (token?: string, options?: ScanOptions): Promise<SearchResult> => {
      const maxRequests = options?.maxRequests ?? MAX_REQUESTS;
      const words =
        term
          ?.split(/\s+/)
          .filter(Boolean)
          .map((word) => normalize(word)) ?? [];
      if (rooms.length === 0) {
        return { highlights: [], groups: [] };
      }
      const dateRange = { before, after };

      let cursor: ScanCursor;
      if (token) {
        cursor = JSON.parse(token);
      } else {
        cursor = Object.fromEntries(
          rooms.map((roomId) => [
            roomId,
            {
              ts: mx.getRoom(roomId)?.getLastActiveTimestamp() || Number.MAX_SAFE_INTEGER,
            },
          ])
        );
      }

      const filter = JSON.stringify(getSearchScanFilter(senders));
      const groups: ResultGroup[] = [];
      let found = 0;
      let scanned = 0;
      let undecryptable = 0;
      let requests = 0;
      let roomId = pickNextRoom(cursor);

      while (
        roomId &&
        found < MATCH_LIMIT &&
        scanned < (found > 0 ? SCAN_BUDGET : EMPTY_SCAN_BUDGET) &&
        requests < maxRequests
      ) {
        let state = cursor[roomId];
        if (!state.started) {
          const from =
            // eslint-disable-next-line no-await-in-loop
            before !== undefined ? await getTokenBefore(mx, roomId, before) : undefined;
          state = { ...state, from, started: true };
        }
        requests += 1;
        // eslint-disable-next-line no-await-in-loop
        const result = await mx.http.authedRequest<MessagesResponse>(
          Method.Get,
          `/rooms/${encodeURIComponent(roomId)}/messages`,
          {
            dir: 'b',
            limit: BATCH_SIZE.toString(),
            filter,
            ...(state.from ? { from: state.from } : {}),
          }
        );

        const { chunk } = result;
        scanned += chunk.length;

        const scanRoomId = roomId;
        // eslint-disable-next-line no-await-in-loop
        const events = await Promise.all(
          chunk.map(async (rawEvent): Promise<IEvent | undefined> => {
            if (rawEvent.type !== MessageEvent.RoomMessageEncrypted) return rawEvent;
            // Decrypt a standalone event: it is not added to any timeline,
            // so a long scan does not keep every event in memory.
            const mEvent = new MatrixEvent({ ...rawEvent, room_id: scanRoomId });
            try {
              await mx.decryptEventIfNeeded(mEvent);
            } catch {
              return undefined;
            }
            if (mEvent.isDecryptionFailure()) return undefined;
            return mEvent.getEffectiveEvent() as IEvent;
          })
        );
        undecryptable += events.filter((event) => !event).length;

        // dir=b returns newest first, so results stay in reverse-chronological order.
        const items: ResultItem[] = [];
        events.forEach((event) => {
          if (!event) return;
          if (!inDateRange(event.origin_server_ts, dateRange)) return;
          const text = getSearchableText(event);
          if (!text) return;
          const haystack = normalize(text, { ignoreWhitespace: false });
          if (
            words.length > 0 &&
            !words.every((word) => matchQuery(haystack, word, { contain: true }))
          )
            return;

          items.push({
            rank: 0,
            event: { ...event, room_id: scanRoomId } as IEventWithRoomId,
            context: { events_before: [], events_after: [], profile_info: {} },
          });
        });

        if (items.length > 0) {
          found += items.length;
          const lastGroup = groups[groups.length - 1];
          if (lastGroup?.roomId === roomId) lastGroup.items.push(...items);
          else groups.push({ roomId, items });
        }

        const lastEvent = chunk[chunk.length - 1];
        const oldestTs = lastEvent?.origin_server_ts ?? state.ts;
        cursor[roomId] = {
          from: result.end,
          ts: oldestTs,
          // No `end` token means we have reached the start of the room's visible history.
          // With `after:`, the room is done once the scan has gone past that date.
          done: !result.end || (after !== undefined && oldestTs < after),
          fetches: (state.fetches ?? 0) + 1,
          started: true,
        };
        roomId = pickNextRoom(cursor);
      }

      const roomStates = Object.values(cursor);
      return {
        nextToken: roomId ? JSON.stringify(cursor) : undefined,
        highlights: term?.split(/\s+/).filter(Boolean) ?? [],
        groups,
        scan: {
          scanned,
          undecryptable,
          // A single "back to" date is only meaningful when scanning one room.
          oldestTs: roomStates.length === 1 && !roomStates[0].done ? roomStates[0].ts : undefined,
          roomsDone: roomStates.filter((state) => state.done).length,
          totalRooms: roomStates.length,
        },
      };
    },
    [mx, rooms, term, senders, before, after]
  );

  return scanMessages;
};
