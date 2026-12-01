import React, { useEffect, useMemo, useState } from 'react';
import { Box, Button, Icon, Icons, Line, Spinner, Text, config, toRem } from 'folds';
import { useAtomValue } from 'jotai';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ResultGroup } from './useMessageSearch';
import { useRoomMessageScan } from './useRoomMessageScan';
import { SearchResultGroup } from './SearchResultGroup';
import { SequenceCard } from '../../components/sequence-card';
import { ContainerColor } from '../../styles/ContainerColor.css';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useSetting } from '../../state/hooks/settings';
import { settingsAtom } from '../../state/settings';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { mDirectAtom } from '../../state/mDirectList';
import { timeDayMonYear } from '../../utils/time';

const mergeAdjacentGroups = (groups: ResultGroup[]): ResultGroup[] =>
  groups.reduce<ResultGroup[]>((merged, group) => {
    const last = merged[merged.length - 1];
    if (last && last.roomId === group.roomId) {
      return [...merged.slice(0, -1), { ...last, items: [...last.items, ...group.items] }];
    }
    return [...merged, group];
  }, []);

type EncryptedSearchResultsProps = {
  /** Encrypted rooms to scan. */
  rooms: string[];
  term: string;
  senders?: string[];
  /** Only messages sent before this timestamp (ms, exclusive). */
  before?: number;
  /** Only messages sent at or after this timestamp (ms). */
  after?: number;
  title: string;
};

/**
 * While loading everything, each page is a single /messages batch so results
 * show up as soon as each batch is decrypted and filtered.
 */
const LOAD_ALL_OPTIONS = { maxRequests: 1 };

/**
 * Search results for encrypted rooms, found by scanning room history on the client.
 * Scanning only continues when the user asks for older messages, or for everything.
 */
export function EncryptedSearchResults({
  rooms,
  term,
  senders,
  before,
  after,
  title,
}: EncryptedSearchResultsProps) {
  const mx = useMatrixClient();
  const mDirects = useAtomValue(mDirectAtom);
  const { navigateRoom } = useRoomNavigate();
  const [mediaAutoLoad] = useSetting(settingsAtom, 'mediaAutoLoad');
  const [urlPreview] = useSetting(settingsAtom, 'urlPreview');
  const [legacyUsernameColor] = useSetting(settingsAtom, 'legacyUsernameColor');
  const [hour24Clock] = useSetting(settingsAtom, 'hour24Clock');
  const [dateFormatString] = useSetting(settingsAtom, 'dateFormatString');

  const scanMessages = useRoomMessageScan({ rooms, term, senders, before, after });
  const [loadingAll, setLoadingAll] = useState(false);

  const { status, data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['search', 'scan', term, rooms, senders, before, after],
    queryFn: ({ pageParam }) => scanMessages(pageParam, loadingAll ? LOAD_ALL_OPTIONS : undefined),
    initialPageParam: '',
    getNextPageParam: (lastPage) => lastPage.nextToken,
  });

  // Keep fetching one batch after another until history runs out or the user stops.
  useEffect(() => {
    if (!loadingAll || isFetchingNextPage) return;
    if (!hasNextPage || error) {
      setLoadingAll(false);
      return;
    }
    fetchNextPage();
  }, [loadingAll, hasNextPage, isFetchingNextPage, error, fetchNextPage]);

  const groups = useMemo(
    () => mergeAdjacentGroups(data?.pages.flatMap((page) => page.groups) ?? []),
    [data]
  );
  const highlights = useMemo(
    () => Array.from(new Set(data?.pages.flatMap((page) => page.highlights))),
    [data]
  );
  const progress = useMemo(() => {
    const pages = data?.pages ?? [];
    const lastScan = pages[pages.length - 1]?.scan;
    return {
      scanned: pages.reduce((sum, page) => sum + (page.scan?.scanned ?? 0), 0),
      undecryptable: pages.reduce((sum, page) => sum + (page.scan?.undecryptable ?? 0), 0),
      oldestTs: lastScan?.oldestTs,
      roomsDone: lastScan?.roomsDone ?? 0,
      totalRooms: lastScan?.totalRooms ?? rooms.length,
    };
  }, [data, rooms.length]);

  const singleRoom = rooms.length === 1;
  let progressText: string;
  const dated = before !== undefined || after !== undefined;
  if (!hasNextPage) {
    const where = singleRoom ? 'this room' : `${progress.totalRooms} encrypted rooms`;
    progressText = dated
      ? `Searched all ${progress.scanned} messages in the date range in ${where}.`
      : `Searched all ${progress.scanned} messages in ${where}.`;
  } else {
    const backTo = progress.oldestTs
      ? `, back to ${timeDayMonYear(progress.oldestTs, dateFormatString)}`
      : '';
    progressText = singleRoom
      ? `Searched ${progress.scanned} messages${backTo}.`
      : `Searched ${progress.scanned} messages in ${progress.totalRooms} encrypted rooms (${progress.roomsDone} fully searched).`;
  }
  if (progress.undecryptable > 0) {
    progressText += ` ${progress.undecryptable} could not be decrypted.`;
  }

  return (
    <Box direction="Column" gap="300">
      <Box direction="Column" gap="200">
        <Text size="H5">{title}</Text>
        <Line size="300" variant="Surface" />
      </Box>

      {status === 'pending' && (
        <Box direction="Column" gap="100">
          {[...Array(4).keys()].map((key) => (
            <SequenceCard variant="SurfaceVariant" key={key} style={{ minHeight: toRem(80) }} />
          ))}
        </Box>
      )}

      {groups.map((group) => {
        const groupRoom = mx.getRoom(group.roomId);
        if (!groupRoom) return null;
        return (
          <Box key={group.roomId} direction="Column" style={{ paddingBottom: config.space.S500 }}>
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
          </Box>
        );
      })}

      {status === 'success' && groups.length === 0 && !hasNextPage && (
        <Box
          className={ContainerColor({ variant: 'Warning' })}
          style={{ padding: config.space.S300, borderRadius: config.radii.R400 }}
          alignItems="Center"
          gap="200"
        >
          <Icon size="200" src={Icons.Info} />
          <Text>No matching messages found.</Text>
        </Box>
      )}

      {status === 'success' && (
        <Box direction="Column" alignItems="Center" gap="200">
          <Text size="T300" align="Center" priority="300">
            {progressText}
          </Text>
          {hasNextPage && !loadingAll && (
            <Box gap="200" justifyContent="Center" wrap="Wrap">
              <Button
                size="300"
                variant="Secondary"
                fill="Soft"
                radii="Pill"
                disabled={isFetchingNextPage}
                before={isFetchingNextPage && <Spinner size="100" variant="Secondary" />}
                onClick={() => fetchNextPage()}
              >
                <Text size="B300">Search Older Messages</Text>
              </Button>
              <Button
                size="300"
                variant="Secondary"
                fill="Soft"
                radii="Pill"
                disabled={isFetchingNextPage}
                onClick={() => setLoadingAll(true)}
              >
                <Text size="B300">Load All</Text>
              </Button>
            </Box>
          )}
          {loadingAll && (
            <Button
              size="300"
              variant="Secondary"
              fill="Soft"
              radii="Pill"
              before={<Spinner size="100" variant="Secondary" />}
              onClick={() => setLoadingAll(false)}
            >
              <Text size="B300">Stop</Text>
            </Button>
          )}
        </Box>
      )}

      {error && (
        <Box
          className={ContainerColor({ variant: 'Critical' })}
          style={{ padding: config.space.S300, borderRadius: config.radii.R400 }}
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
