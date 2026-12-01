/*
Cinny Project
Copyright 2021-present Ajay Bura
SPDX-License-Identifier: AGPL-3.0-only
https://cinny.in

Please see LICENSE file in root of repository for full details.
*/

import React, { useMemo } from 'react';
import { Box, Button, Icon, Icons, Line, Spinner, Text, config, toRem } from 'folds';
import { useAtomValue } from 'jotai';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ResultGroup } from './useMessageSearch';
import { useRoomMessageScan } from './useRoomMessageScan';
import { SearchGroupMessages, SearchResultGroup } from './SearchResultGroup';
import { SequenceCard } from '../../components/sequence-card';
import { ContainerColor } from '../../styles/ContainerColor.css';
import { useClient } from '../../hooks/useClient';
import { useObservableValue } from '../../hooks/useObservableValue';
import { useSettings } from '../../state/hooks/settings';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { mDirectAtom } from '../../state/mDirectList';
import { GetRoomNameCallback } from '../../hooks/storage/useGetRoomName';
import { GetRoomAvatarCallback } from '../../hooks/storage/useGetRoomAvatar';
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
  title: string;
  getRoomName: GetRoomNameCallback;
  getRoomAvatar: GetRoomAvatarCallback;
};

/**
 * Search results for encrypted rooms, found by scanning room history on the client.
 * Scanning only continues when the user asks for older messages.
 */
export function EncryptedSearchResults({
  rooms,
  term,
  senders,
  title,
  getRoomName,
  getRoomAvatar,
}: EncryptedSearchResultsProps) {
  const ct = useClient();
  const mDirects = useAtomValue(mDirectAtom);
  const roomToTimeline = useObservableValue(ct.roomToTimeline);
  const { navigateRoom } = useRoomNavigate();
  const { mediaAutoLoad, urlPreview, legacyUsernameColor, hour24Clock, dateFormatString } =
    useSettings();

  const scanMessages = useRoomMessageScan({ rooms, term, senders });

  const { status, data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['search', 'scan', term, rooms, senders],
    queryFn: ({ pageParam }) => scanMessages(pageParam),
    initialPageParam: '',
    getNextPageParam: (lastPage) => lastPage.nextToken,
  });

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
  if (!hasNextPage) {
    progressText = singleRoom
      ? `Searched all ${progress.scanned} messages in this room.`
      : `Searched all ${progress.scanned} messages in ${progress.totalRooms} encrypted rooms.`;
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

      {groups.map((group) => (
        <SearchResultGroup
          key={group.roomId}
          roomId={group.roomId}
          items={group.items}
          getRoomName={getRoomName}
          getRoomAvatar={getRoomAvatar}
        >
          <SearchGroupMessages
            roomId={group.roomId}
            timeline={roomToTimeline.get(group.roomId)}
            highlights={highlights}
            items={group.items}
            mediaAutoLoad={mediaAutoLoad}
            urlPreview={urlPreview}
            onOpen={navigateRoom}
            legacyUsernameColor={legacyUsernameColor || mDirects.has(group.roomId)}
            hour24Clock={hour24Clock}
            dateFormatString={dateFormatString}
            getRoomName={getRoomName}
          />
        </SearchResultGroup>
      ))}

      {status === 'success' && groups.length === 0 && !hasNextPage && (
        <Box
          className={ContainerColor({ variant: 'Warning' })}
          style={{ padding: config.space.S300, borderRadius: config.radii.R400 }}
          alignItems="Center"
          gap="200"
        >
          <Icon size="200" src={Icons.Info} />
          <Text>
            No results found for <b>{`"${term}"`}</b>
          </Text>
        </Box>
      )}

      {status === 'success' && (
        <Box direction="Column" alignItems="Center" gap="200">
          <Text size="T300" align="Center" priority="300">
            {progressText}
          </Text>
          {hasNextPage && (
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
