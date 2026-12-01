import React, { RefObject, useEffect, useMemo, useRef } from 'react';
import { Text, Box, Icon, Icons, config, Spinner, IconButton, Line, toRem } from 'folds';
import { useAtomValue } from 'jotai';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { SearchOrderBy } from 'matrix-js-sdk';
import { PageHero, PageHeroEmpty, PageHeroSection } from '../../components/page';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { _SearchPathSearchParams } from '../../pages/paths';
import { useSetting } from '../../state/hooks/settings';
import { settingsAtom } from '../../state/settings';
import { SequenceCard } from '../../components/sequence-card';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { ScrollTopContainer } from '../../components/scroll-top-container';
import { ContainerColor } from '../../styles/ContainerColor.css';
import { decodeSearchParamValueArray } from '../../pages/pathUtils';
import { useRooms } from '../../state/hooks/roomList';
import { allRoomsAtom } from '../../state/room-list/roomList';
import { mDirectAtom } from '../../state/mDirectList';
import { MessageSearchParams, useMessageSearch } from './useMessageSearch';
import { SearchResultGroup } from './SearchResultGroup';
import { EncryptedSearchResults } from './EncryptedSearchResults';
import { isEverywhere, parseSearchQuery } from './searchQuery';
import { resolveSearchQuery } from './resolveSearchQuery';
import { SearchQueryNotices } from './SearchQuerySummary';
import { roomInsertValue } from './useOperatorSuggestions';
import { SearchInput } from './SearchInput';
import { VirtualTile } from '../../components/virtualizer';

const useSearchPathSearchParams = (searchParams: URLSearchParams): _SearchPathSearchParams =>
  useMemo(
    () => ({
      global: searchParams.get('global') ?? undefined,
      term: searchParams.get('term') ?? undefined,
      order: searchParams.get('order') ?? undefined,
      rooms: searchParams.get('rooms') ?? undefined,
      senders: searchParams.get('senders') ?? undefined,
    }),
    [searchParams]
  );

type MessageSearchProps = {
  rooms: string[];
  senders?: string[];
  scrollRef: RefObject<HTMLDivElement>;
};
export function MessageSearch({ rooms, senders, scrollRef }: MessageSearchProps) {
  const mx = useMatrixClient();
  const mDirects = useAtomValue(mDirectAtom);
  const allRooms = useRooms(mx, allRoomsAtom, mDirects);
  const [mediaAutoLoad] = useSetting(settingsAtom, 'mediaAutoLoad');
  const [urlPreview] = useSetting(settingsAtom, 'urlPreview');
  const [legacyUsernameColor] = useSetting(settingsAtom, 'legacyUsernameColor');

  const [hour24Clock] = useSetting(settingsAtom, 'hour24Clock');
  const [dateFormatString] = useSetting(settingsAtom, 'dateFormatString');

  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollTopAnchorRef = useRef<HTMLDivElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const searchPathSearchParams = useSearchPathSearchParams(searchParams);
  const { navigateRoom } = useRoomNavigate();

  // Links may still scope the search with `rooms` / `global` (e.g. the room header's search
  // button). Those are turned into `in:` operators so they show up as chips in the search box.
  useEffect(() => {
    const { rooms: roomsParam, global } = searchPathSearchParams;
    if (!roomsParam && !global) return;
    const operators = [
      ...(global === 'true' ? ['in:all'] : []),
      ...decodeSearchParamValueArray(roomsParam ?? '')
        .filter((roomId) => allRooms.includes(roomId))
        .map((roomId) => `in:${roomInsertValue(mx, roomId, allRooms)}`),
    ];
    setSearchParams(
      (prevParams) => {
        const newParams = new URLSearchParams(prevParams);
        newParams.delete('rooms');
        newParams.delete('global');
        const term = [newParams.get('term'), ...operators].filter(Boolean).join(' ');
        newParams.delete('term');
        if (term) newParams.append('term', term);
        return newParams;
      },
      { replace: true }
    );
  }, [mx, allRooms, searchPathSearchParams, setSearchParams]);
  const searchParamsSenders = useMemo(() => {
    if (searchPathSearchParams.senders) {
      return decodeSearchParamValueArray(searchPathSearchParams.senders);
    }
    return undefined;
  }, [searchPathSearchParams.senders]);

  // The raw term as typed, including operators such as `in:` and `from:`.
  const rawTerm = searchPathSearchParams.term;
  const query = useMemo(() => parseSearchQuery(rawTerm ?? ''), [rawTerm]);

  // The page's rooms (this space, or Home), or every joined room with `in:all`.
  const filterRooms = query.in.some(isEverywhere) ? undefined : rooms;
  const resolved = useMemo(
    () => resolveSearchQuery(mx, query, allRooms, filterRooms ?? allRooms),
    [mx, query, allRooms, filterRooms]
  );
  const queryErrors = useMemo(
    () => [...query.errors, ...resolved.errors],
    [query.errors, resolved.errors]
  );

  const msgSearchParams: MessageSearchParams = useMemo(
    () => ({
      term: query.text,
      order: searchPathSearchParams.order ?? SearchOrderBy.Recent,
      // Rooms named with `in:` take precedence over the page's rooms.
      rooms: resolved.rooms ?? filterRooms,
      senders: resolved.senders ?? searchParamsSenders ?? senders,
      before: query.before,
      after: query.after,
    }),
    [query, resolved, searchPathSearchParams.order, filterRooms, searchParamsSenders, senders]
  );
  // Operators are shown as filter chips, so the title only repeats the keywords.
  const resultsTitle = query.text ? `Results for "${query.text}"` : 'Results';
  // `in:` only narrows where to look: a search needs keywords, a person or a date.
  const hasCriteria =
    !!query.text ||
    query.from.length > 0 ||
    query.before !== undefined ||
    query.after !== undefined;
  // Search only once the operators make sense.
  const searchable = hasCriteria && queryErrors.length === 0;

  // The server cannot search encrypted rooms, so they are scanned on the client.
  // Everything else goes to server-side search.
  const encryptedRooms = useMemo(
    () => new Set(allRooms.filter((roomId) => mx.getRoom(roomId)?.hasEncryptionStateEvent())),
    [mx, allRooms]
  );
  const scanRooms = useMemo(
    () => (msgSearchParams.rooms ?? allRooms).filter((roomId) => encryptedRooms.has(roomId)),
    [msgSearchParams.rooms, allRooms, encryptedRooms]
  );
  const serverSearchParams: MessageSearchParams = useMemo(
    () => ({
      ...msgSearchParams,
      rooms: msgSearchParams.rooms?.filter((roomId) => !encryptedRooms.has(roomId)),
    }),
    [msgSearchParams, encryptedRooms]
  );
  // `rooms: undefined` means a global search across all joined rooms.
  const hasServerRooms =
    serverSearchParams.rooms === undefined || serverSearchParams.rooms.length > 0;
  // Server-side search needs keywords; the client-side scan can also list every message
  // matching just the operators (e.g. `from:@alice:example.org after:2026-10-01`).
  const serverEnabled = searchable && !!msgSearchParams.term && hasServerRooms;
  const scanEnabled = searchable && scanRooms.length > 0;
  const serverNeedsKeyword = searchable && !msgSearchParams.term && hasServerRooms;

  const searchMessages = useMessageSearch(serverSearchParams);

  const { status, data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    enabled: serverEnabled,
    queryKey: [
      'search',
      'server',
      serverSearchParams.term,
      serverSearchParams.order,
      serverSearchParams.rooms,
      serverSearchParams.senders,
      serverSearchParams.before,
      serverSearchParams.after,
    ],
    queryFn: ({ pageParam }) => searchMessages(pageParam),
    initialPageParam: '',
    getNextPageParam: (lastPage) => lastPage.nextToken,
  });

  const groups = useMemo(() => data?.pages.flatMap((result) => result.groups) ?? [], [data]);
  const highlights = useMemo(() => {
    const mixed = data?.pages.flatMap((result) => result.highlights);
    return Array.from(new Set(mixed));
  }, [data]);

  const virtualizer = useVirtualizer({
    count: groups.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 40,
    overscan: 1,
  });
  const vItems = virtualizer.getVirtualItems();

  const handleSearch = (term: string) => {
    setSearchParams((prevParams) => {
      const newParams = new URLSearchParams(prevParams);
      newParams.delete('term');
      newParams.append('term', term);
      return newParams;
    });
  };
  const handleSearchClear = () => {
    setSearchParams((prevParams) => {
      const newParams = new URLSearchParams(prevParams);
      newParams.delete('term');
      return newParams;
    });
  };

  const handleOrderChange = (order?: string) => {
    setSearchParams((prevParams) => {
      const newParams = new URLSearchParams(prevParams);
      newParams.delete('order');
      if (order) {
        newParams.append('order', order);
      }
      return newParams;
    });
  };

  const lastVItem = vItems[vItems.length - 1];
  const lastVItemIndex: number | undefined = lastVItem?.index;
  const lastGroupIndex = groups.length - 1;
  useEffect(() => {
    if (
      lastGroupIndex > -1 &&
      lastGroupIndex === lastVItemIndex &&
      !isFetchingNextPage &&
      hasNextPage
    ) {
      fetchNextPage();
    }
  }, [lastVItemIndex, lastGroupIndex, fetchNextPage, isFetchingNextPage, hasNextPage]);

  return (
    <Box direction="Column" gap="700">
      <ScrollTopContainer scrollRef={scrollRef} anchorRef={scrollTopAnchorRef}>
        <IconButton
          onClick={() => virtualizer.scrollToOffset(0)}
          variant="SurfaceVariant"
          radii="Pill"
          outlined
          size="300"
          aria-label="Scroll to Top"
        >
          <Icon src={Icons.ChevronTop} size="300" />
        </IconButton>
      </ScrollTopContainer>
      <Box ref={scrollTopAnchorRef} direction="Column" gap="300">
        <SearchInput
          term={rawTerm}
          active={searchable}
          loading={serverEnabled && status === 'pending'}
          searchInputRef={searchInputRef}
          onSearch={handleSearch}
          onReset={handleSearchClear}
          joinedRooms={allRooms}
          scopeRooms={msgSearchParams.rooms ?? allRooms}
          resolvedRooms={resolved.rooms}
          dateFormatString={dateFormatString}
          order={msgSearchParams.order}
          onOrderChange={handleOrderChange}
        />
        <SearchQueryNotices errors={queryErrors} serverNeedsKeyword={serverNeedsKeyword} />
      </Box>

      {!hasCriteria && (
        <PageHeroEmpty>
          <PageHeroSection>
            <PageHero
              icon={<Icon size="600" src={Icons.Message} />}
              title="Search Messages"
              subTitle="Find helpful messages in your community by searching with related keywords."
            />
          </PageHeroSection>
        </PageHeroEmpty>
      )}

      {serverEnabled && !scanEnabled && groups.length === 0 && status === 'success' && (
        <Box
          className={ContainerColor({ variant: 'Warning' })}
          style={{ padding: config.space.S300, borderRadius: config.radii.R400 }}
          alignItems="Center"
          gap="200"
        >
          <Icon size="200" src={Icons.Info} />
          <Text>
            No results found for <b>{`"${query.text}"`}</b>
          </Text>
        </Box>
      )}

      {((serverEnabled && status === 'pending') || (groups.length > 0 && vItems.length === 0)) && (
        <Box direction="Column" gap="100">
          {[...Array(8).keys()].map((key) => (
            <SequenceCard variant="SurfaceVariant" key={key} style={{ minHeight: toRem(80) }} />
          ))}
        </Box>
      )}

      {vItems.length > 0 && (
        <Box direction="Column" gap="300">
          <Box direction="Column" gap="200">
            <Text size="H5">{resultsTitle}</Text>
            <Line size="300" variant="Surface" />
          </Box>
          <div
            style={{
              position: 'relative',
              height: virtualizer.getTotalSize(),
            }}
          >
            {vItems.map((vItem) => {
              const group = groups[vItem.index];
              if (!group) return null;
              const groupRoom = mx.getRoom(group.roomId);
              if (!groupRoom) return null;

              return (
                <VirtualTile
                  virtualItem={vItem}
                  style={{ paddingBottom: config.space.S500 }}
                  ref={virtualizer.measureElement}
                  key={vItem.index}
                >
                  <SearchResultGroup
                    room={groupRoom}
                    highlights={highlights}
                    items={group.items}
                    mediaAutoLoad={mediaAutoLoad}
                    urlPreview={urlPreview}
                    onOpen={navigateRoom}
                    legacyUsernameColor={legacyUsernameColor || mDirects.has(groupRoom.roomId)}
                    hour24Clock={hour24Clock}
                    dateFormatString={dateFormatString}
                  />
                </VirtualTile>
              );
            })}
          </div>
          {isFetchingNextPage && (
            <Box justifyContent="Center" alignItems="Center">
              <Spinner size="600" variant="Secondary" />
            </Box>
          )}
        </Box>
      )}

      {scanEnabled && rawTerm && (
        <EncryptedSearchResults
          key={JSON.stringify([rawTerm, scanRooms, msgSearchParams.senders])}
          rooms={scanRooms}
          term={query.text}
          senders={msgSearchParams.senders}
          before={msgSearchParams.before}
          after={msgSearchParams.after}
          title={
            serverEnabled || serverNeedsKeyword
              ? `${resultsTitle} in encrypted rooms`
              : resultsTitle
          }
        />
      )}

      {error && (
        <Box
          className={ContainerColor({ variant: 'Critical' })}
          style={{
            padding: config.space.S300,
            borderRadius: config.radii.R400,
          }}
          direction="Column"
          gap="200"
        >
          <Text size="L400">{error.name}</Text>
          <Text size="T300">{error.message}</Text>
        </Box>
      )}
    </Box>
  );
}
