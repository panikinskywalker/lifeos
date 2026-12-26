import { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import { allOrgs, allPlaces, mapsLink, parentChain, visitsOf, ORG_KINDS, PLACE_KINDS, type PlaceData } from '@modules/places';
import { useLive } from '@ui/hooks';
import { ActionSheet, ChipRow, EmptyState, FilterChip, IconButton, RowItem, RowList, Screen, Section } from '@ui/kit';
import { useTheme } from '@ui/theme/ThemeProvider';
import { kindIcon, kindLabel, PlaceCard, PlaceHeader } from './art';
import { placeLine } from './sections';

/**
 * Places (the board's home, R3): your places by city — a Header · a place
 * for each city, then its Place · cards, most visited first — with a chip
 * per kind, then your organisations. Countries, cities and areas are the
 * headers, not cards. + adds either.
 */

type Props = { ctx: LifeOSContext; params: Record<string, string> };
/** Organisations shown before All. */
const ORGS_SHOWN = 6;
const CONTAINERS = new Set(['city', 'country']);

interface Group {
  city: ObjectRecord<PlaceData> | null;
  places: Array<{ p: ObjectRecord<PlaceData>; visits: number; line: string }>;
}

export function PlacesHome({ ctx }: Props) {
  const router = useRouter();
  const t = useTheme();
  const [adding, setAdding] = useState(false);
  const [allShown, setAllShown] = useState(false);
  const [kind, setKind] = useState<string | null>(null);
  const data = useLive(
    (os) => {
      const places = allPlaces(os);
      const groups = new Map<string, Group>();
      for (const p of places) {
        if (CONTAINERS.has(p.data.kind) || (kind && p.data.kind !== kind)) continue;
        const city = parentChain(os, p).find((x) => x.data.kind === 'city') ?? null;
        const key = city?.id ?? '';
        if (!groups.has(key)) groups.set(key, { city, places: [] });
        groups.get(key)!.places.push({ p, visits: visitsOf(os, p.id, { inside: true }).length, line: placeLine(os, p) });
      }
      const list = [...groups.values()];
      for (const g of list) g.places.sort((a, b) => b.visits - a.visits || a.p.title.localeCompare(b.p.title));
      list.sort((a, b) => (a.city ? 0 : 1) - (b.city ? 0 : 1) || b.places.reduce((n, x) => n + x.visits, 0) - a.places.reduce((n, x) => n + x.visits, 0));
      const kinds = PLACE_KINDS.filter((k) => !CONTAINERS.has(k.value) && places.some((p) => p.data.kind === k.value));
      return { groups: list, kinds, places: places.length, orgs: allOrgs(os) };
    },
    [kind],
  );
  const back = () => (router.canGoBack() ? router.back() : router.replace('/browse'));
  const add = (object: 'place' | 'org') => router.push(`/entity/${object}/new` as never);
  const open = (id: string) => router.push(`/entity/place/${id}` as never);
  return (
    <Screen title="Places" subtitle={`${data.places} places · ${data.orgs.length} organisations`} onBack={back} right={<IconButton icon="plus" filled={t.c.accent.mustard} color={t.c.fg.onAccent} accessibilityLabel="Add a place or organisation" onPress={() => setAdding(true)} />}>
      {data.kinds.length > 1 ? (
        <ChipRow>
          <FilterChip label="All" selected={!kind} onPress={() => setKind(null)} />
          {data.kinds.map((k) => (
            <FilterChip key={k.value} label={k.label} icon={k.icon} selected={kind === k.value} onPress={() => setKind(kind === k.value ? null : k.value)} />
          ))}
        </ChipRow>
      ) : null}
      {!data.groups.length ? (
        <EmptyState icon="location" line="Places come from your calendar, booking mails and what you say (“dinner at Toit in Indiranagar”)." action="Add a place" onAction={() => add('place')} />
      ) : (
        data.groups.map((g) => (
          <View key={g.city?.id ?? 'elsewhere'} style={{ gap: 10 }}>
            <PlaceHeader title={g.city?.title ?? 'Elsewhere'} sub={g.city ? parentChain(ctx, g.city).map((x) => x.title).join(' · ') || `${g.places.length} places` : `${g.places.length} places`} share={g.city ? `${g.city.title} ${mapsLink(g.city)}` : null} />
            {g.places.map(({ p, visits, line }) => (
              <PlaceCard key={p.id} place={p} badge={{ icon: kindIcon(p.data.kind), color: '#F6E27F', label: visits ? `${visits} visit${visits === 1 ? '' : 's'}` : kindLabel(p.data.kind) }} pill={kindLabel(p.data.kind)} line={line || null} onPress={() => open(p.id)} />
            ))}
          </View>
        ))
      )}
      {kind ? null : (
        <Section title="Organisations" meta={data.orgs.length ? String(data.orgs.length) : undefined} action={data.orgs.length > ORGS_SHOWN ? (allShown ? 'Fewer' : 'All') : undefined} onAction={() => setAllShown((x) => !x)}>
          {data.orgs.length ? (
            <RowList>
              {(allShown ? data.orgs : data.orgs.slice(0, ORGS_SHOWN)).map((o) => {
                const k = ORG_KINDS.find((x) => x.value === o.data.kind);
                return <RowItem key={o.id} icon={k?.icon ?? 'briefcase'} tint="finance" title={o.title} subtitle={k?.label ?? null} chevron onPress={() => router.push(`/entity/org/${o.id}` as never)} />;
              })}
            </RowList>
          ) : (
            <EmptyState icon="briefcase" line="Shops, banks and companies you pay or deal with." action="Add an organisation" onAction={() => add('org')} />
          )}
        </Section>
      )}
      <ActionSheet
        visible={adding}
        onClose={() => setAdding(false)}
        title="Add"
        actions={[
          { label: 'Place', icon: 'location', onPress: () => add('place') },
          { label: 'Organisation', icon: 'briefcase', onPress: () => add('org') },
        ]}
      />
    </Screen>
  );
}
