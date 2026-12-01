/*
Cinny Project
Copyright 2021-present Ajay Bura
SPDX-License-Identifier: AGPL-3.0-only
https://cinny.in

Please see LICENSE file in root of repository for full details.
*/

import { useCallback } from 'react';
import { ClientEvent, MessageEventWithoutRoomId } from 'neurone/lib/api/types';
import { getMessages, GetMessagesOK } from 'neurone/lib/api/matrix/client/v3/rooms';
import { parseMatrixResp, printMatrixError } from 'neurone/lib/matrix-request';
import { useClient } from '../../hooks/useClient';
import { getSearchScanFilter } from '../../../client/filter';
import { rContent, rRelatesTo } from '../../../client/reader';
import { MessageEvent } from '../../../types/matrix/room';
import { trimReplyFromBody } from '../../utils/room';
import { matchQuery, normalize } from '../../utils/AsyncSearch';
import { MessageSearchResult, ResultGroup, ResultItem } from './useMessageSearch';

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

const getSearchableText = (event: MessageEventWithoutRoomId): string | undefined => {
  if (event.type !== MessageEvent.RoomMessage) return undefined;
  const { content } = event;

  // Edits are matched through the original event, not the replacement event.
  if (rRelatesTo.relType(rContent.relatesTo(content)) === 'm.replace') return undefined;

  const body = rContent.body(content);
  if (typeof body !== 'string') return undefined;
  return trimReplyFromBody(body);
};

export type RoomMessageScanParams = {
  /** Encrypted rooms to scan. */
  rooms: string[];
  term?: string;
  senders?: string[];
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
  const ct = useClient();
  const { rooms, term, senders } = params;

  const scanMessages = useCallback(
    async (token?: string): Promise<MessageSearchResult> => {
      const words =
        term
          ?.split(/\s+/)
          .filter(Boolean)
          .map((word) => normalize(word)) ?? [];
      if (rooms.length === 0 || words.length === 0) {
        return { highlights: [], groups: [] };
      }

      let cursor: ScanCursor;
      if (token) {
        cursor = JSON.parse(token);
      } else {
        const latestEvents = ct.roomToLatestEvent.read;
        cursor = Object.fromEntries(
          rooms.map((roomId) => [
            roomId,
            { ts: latestEvents.get(roomId)?.origin_server_ts ?? Number.MAX_SAFE_INTEGER },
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
        requests < MAX_REQUESTS
      ) {
        const state = cursor[roomId];
        requests += 1;
        // eslint-disable-next-line no-await-in-loop
        const resp = await ct.requestAuthJSON(
          getMessages({
            pathParams: { roomId },
            searchParams: { dir: 'b', from: state.from, limit: BATCH_SIZE, filter },
          })
        );
        // eslint-disable-next-line no-await-in-loop
        const [err, result] = await parseMatrixResp<GetMessagesOK>(resp);
        if (err) throw new Error(printMatrixError(err));

        const chunk = result.chunk as MessageEventWithoutRoomId[];
        scanned += chunk.length;

        const decryptRoomId = roomId;
        // eslint-disable-next-line no-await-in-loop
        const events = await Promise.all(
          chunk.map((event) =>
            event.type === MessageEvent.RoomMessageEncrypted
              ? ct.decryption.decryptUntracked(decryptRoomId, event)
              : event
          )
        );
        undecryptable += events.filter((event) => !event).length;

        // dir=b returns newest first, so results stay in reverse-chronological order.
        const items: ResultItem[] = [];
        events.forEach((event) => {
          if (!event) return;
          const text = getSearchableText(event);
          if (!text) return;
          const haystack = normalize(text, { ignoreWhitespace: false });
          if (!words.every((word) => matchQuery(haystack, word, { contain: true }))) return;

          items.push({
            rank: 0,
            event: { ...event, room_id: decryptRoomId } as ClientEvent,
            context: {},
          });
        });

        if (items.length > 0) {
          found += items.length;
          const lastGroup = groups[groups.length - 1];
          if (lastGroup?.roomId === roomId) lastGroup.items.push(...items);
          else groups.push({ roomId, items });
        }

        const lastEvent = chunk[chunk.length - 1];
        // No `end` token means we have reached the start of the room's visible history.
        cursor[roomId] = {
          from: result.end,
          ts: lastEvent?.origin_server_ts ?? state.ts,
          done: !result.end,
          fetches: (state.fetches ?? 0) + 1,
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
    [ct, rooms, term, senders]
  );

  return scanMessages;
};
