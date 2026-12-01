import {
  IEventWithRoomId,
  IResultContext,
  ISearchRequestBody,
  ISearchResponse,
  ISearchResult,
  SearchOrderBy,
} from 'matrix-js-sdk';
import { useCallback } from 'react';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { inDateRange } from './searchQuery';

export type ResultItem = {
  rank: number;
  event: IEventWithRoomId;
  context: IResultContext;
};

export type ResultGroup = {
  roomId: string;
  items: ResultItem[];
};

export type ScanProgress = {
  /** Number of events fetched from history in this page. */
  scanned: number;
  /** Number of encrypted events that could not be decrypted in this page. */
  undecryptable: number;
  /** Timestamp of the oldest event reached in the room currently being scanned. */
  oldestTs?: number;
  /** Number of rooms whose history has been fully scanned. */
  roomsDone: number;
  /** Number of rooms being scanned. */
  totalRooms: number;
};

export type SearchResult = {
  nextToken?: string;
  highlights: string[];
  groups: ResultGroup[];
  /** Present only for client-side scans of encrypted rooms. */
  scan?: ScanProgress;
};

const groupSearchResult = (results: ISearchResult[]): ResultGroup[] => {
  const groups: ResultGroup[] = [];

  results.forEach((item) => {
    const roomId = item.result.room_id;
    const resultItem: ResultItem = {
      rank: item.rank,
      event: item.result,
      context: item.context,
    };

    const lastAddedGroup: ResultGroup | undefined = groups[groups.length - 1];
    if (lastAddedGroup && roomId === lastAddedGroup.roomId) {
      lastAddedGroup.items.push(resultItem);
      return;
    }
    groups.push({
      roomId,
      items: [resultItem],
    });
  });

  return groups;
};

const parseSearchResult = (result: ISearchResponse): SearchResult => {
  const roomEvents = result.search_categories.room_events;

  const searchResult: SearchResult = {
    nextToken: roomEvents?.next_batch,
    highlights: roomEvents?.highlights ?? [],
    groups: groupSearchResult(roomEvents?.results ?? []),
  };

  return searchResult;
};

export type MessageSearchParams = {
  term?: string;
  order?: string;
  rooms?: string[];
  senders?: string[];
  /** Only messages sent before this timestamp (ms, exclusive). */
  before?: number;
  /** Only messages sent at or after this timestamp (ms). */
  after?: number;
};

/**
 * Server-side search has no date filter, so date-filtered pages are filtered here.
 * Keep fetching (up to this many requests) so a page is rarely empty.
 */
const MAX_DATE_FILTERED_REQUESTS = 10;

export const useMessageSearch = (params: MessageSearchParams) => {
  const mx = useMatrixClient();
  const { term, order, rooms, senders, before, after } = params;

  const searchMessages = useCallback(
    async (nextBatch?: string) => {
      if (!term)
        return {
          highlights: [],
          groups: [],
        };
      const limit = 20;

      const requestBody: ISearchRequestBody = {
        search_categories: {
          room_events: {
            event_context: {
              before_limit: 0,
              after_limit: 0,
              include_profile: false,
            },
            filter: {
              limit,
              rooms,
              senders,
            },
            include_state: false,
            order_by: order as SearchOrderBy.Recent,
            search_term: term,
          },
        },
      };

      const search = async (batch?: string) =>
        parseSearchResult(
          await mx.search({
            body: requestBody,
            next_batch: batch === '' ? undefined : batch,
          })
        );

      if (before === undefined && after === undefined) return search(nextBatch);

      const range = { before, after };
      const filtered: SearchResult = { highlights: [], groups: [], nextToken: nextBatch };
      for (let i = 0; i < MAX_DATE_FILTERED_REQUESTS; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const page = await search(filtered.nextToken);
        filtered.nextToken = page.nextToken;
        filtered.highlights.push(...page.highlights);
        page.groups.forEach((group) => {
          const items = group.items.filter((item) =>
            inDateRange(item.event.origin_server_ts, range)
          );
          if (items.length > 0) filtered.groups.push({ ...group, items });
        });
        if (filtered.groups.length > 0 || !filtered.nextToken) break;
      }
      return filtered;
    },
    [mx, term, order, rooms, senders, before, after]
  );

  return searchMessages;
};
