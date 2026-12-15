import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { format } from 'date-fns';
import type { LifeOSContext } from '@core/registry/context';
import type { ObjectRecord } from '@core/domain/types';
import { useLive, useOS } from '@ui/hooks';
import { useTheme } from '@ui/theme/ThemeProvider';
import { blocks } from '@ui/theme/tokens';
import { Disc, EmptyState, Icon, ScreenHeader, SectionHead, Text, useBottomBarInset } from '@ui/kit';
import type { BillData } from '@modules/finance/bills';
import { swConfig } from '@modules/finance/splitwise';
import { ExpenseSheet, SettleSheet } from '../../screens/ExpenseSheet';
import { PayOrRemind } from '../../screens/PayOrRemind';
import { groupBalances, groupRecords, udhariPeople, type PersonRow } from './data';
import { GroupTiles, PersonBody, TopStrip } from './home';

/**
 * Splitwise's two basic pages, in Udhari: a friend (NR-Money-Splitwise-Person:
 * what's between you, Splitwise's figure, Settle up, Remind, Add expense, and
 * every expense under its group) and a group (your net in it, each member's
 * balance with Settle up, Add expense in the group, its expenses newest first).
 * An expense opens to edit or delete.
 */

const INK = '#0B0B0D';

function useLayout() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const bottom = useBottomBarInset();
  return { t, style: { paddingTop: insets.top + 12, paddingHorizontal: t.layout.gutter, paddingBottom: bottom + 24, gap: 20 } };
}
const backOf = (router: ReturnType<typeof useRouter>) => () => (router.canGoBack() ? router.back() : router.replace('/board/udhari' as never));

/** A 48-high pill in a coloured hero: dark, or white. */
function HeroButton({ title, icon, light, onPress }: { title: string; icon: string; light?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={({ pressed }) => ({ flex: 1, height: 48, borderRadius: 999, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: light ? '#F5F5F7' : INK, opacity: pressed ? 0.85 : 1 })}>
      <Icon name={icon} size={16} color={light ? INK : '#F5F5F7'} />
      <Text style={{ fontSize: 15, lineHeight: 20, fontWeight: '700', color: light ? INK : '#F5F5F7' }}>{title}</Text>
    </Pressable>
  );
}

/** A friend: the balance first, the buttons, then everything between you. */
export function UdhariFriend({ params }: { ctx: LifeOSContext; params: Record<string, string> }) {
  const os = useOS();
  const router = useRouter();
  const { t, style } = useLayout();
  const id = params.person ?? '';
  const row = useLive((o): PersonRow | null => {
    const p = udhariPeople(o);
    const found = [...p.owe, ...p.owed, ...p.settled].find((r) => r.personId === id);
    if (found) return found;
    const person = o.records.get(id);
    return person ? { personId: id, name: person.title, amount: 0, tags: [], oldestDays: null, linked: !!swConfig(o).people[id], open: [], swAmount: null, friendId: swConfig(o).people[id]?.sw ?? null, swOnly: false, swOther: {}, by: [] } : null;
  }, [id]);
  const [adding, setAdding] = useState<{ bill?: ObjectRecord<BillData> | null } | null>(null);
  const [settling, setSettling] = useState(false);
  if (!row) {
    return (
      <View style={{ flex: 1, backgroundColor: t.c.bg.ground }}>
        <ScrollView contentContainerStyle={style}>
          <ScreenHeader title="Not here" subtitle="Udhari" onBack={backOf(router)} />
          <EmptyState icon="people" line="That person isn’t here any more." bare />
        </ScrollView>
      </View>
    );
  }
  const first = row.name.split(' ')[0]!;
  const n = row.swOnly ? (row.swAmount ?? 0) : row.amount;
  const fill = n > 0 ? blocks.lime : n < 0 ? blocks.pink : t.c.bg.tileRaised;
  const ink = n === 0 ? t.c.fg.primary : INK;
  const sw = row.swAmount;
  return (
    <View style={{ flex: 1, backgroundColor: t.c.bg.ground }}>
      <ScrollView contentContainerStyle={style}>
        <ScreenHeader title={row.name} subtitle="Udhari" onBack={backOf(router)} />
        <View style={{ padding: 20, borderRadius: 32, backgroundColor: fill, gap: 14, overflow: 'hidden' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Disc name={row.name} colorKey={row.personId} size={48} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: '700', letterSpacing: 0.9, color: ink }}>{n > 0 ? `${first.toUpperCase()} OWES YOU` : n < 0 ? `YOU OWE ${first.toUpperCase()}` : 'ALL SQUARE'}</Text>
              <Text style={{ fontSize: 44, lineHeight: 48, fontWeight: '700', letterSpacing: -1.8, color: ink }}>{os.format.currency(Math.round(Math.abs(n)))}</Text>
            </View>
          </View>
          {sw !== null && !row.swOnly ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 16, backgroundColor: INK }}>
              <Text style={{ flex: 1, fontSize: 14, fontWeight: '600', color: '#F5F5F7' }}>Splitwise says</Text>
              <Text style={{ fontSize: 15, fontWeight: '700', color: Math.abs(sw - row.amount) < 1 ? blocks.mint : t.c.alert.coralText }}>{`${sw > 0 ? '' : sw < 0 ? 'you owe ' : ''}${os.format.currency(Math.round(Math.abs(sw)))}${Math.abs(sw - row.amount) < 1 ? ' · in step' : ` · ${os.format.currency(Math.round(Math.abs(sw - row.amount)))} apart`}`}</Text>
            </View>
          ) : null}
          {!row.swOnly ? (
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <HeroButton title="Add expense" icon="plus" onPress={() => setAdding({})} />
                <HeroButton title="Settle up" icon="check" light onPress={() => setSettling(true)} />
              </View>
            </View>
          ) : null}
        </View>
        {row.amount && !row.swOnly ? <PayOrRemind personId={row.personId} name={row.name} balance={row.amount} open={row.open} /> : null}
        <PersonBody row={row} page onEdit={(billId) => { const b = os.records.get<BillData>(billId); if (b) setAdding({ bill: b }); }} onLinked={(pid) => router.replace(`/board/udhari/friend?person=${encodeURIComponent(pid)}` as never)} />
      </ScrollView>
      <TopStrip />
      <ExpenseSheet visible={!!adding} onClose={() => setAdding(null)} withPerson={row.swOnly ? undefined : row.personId} bill={adding?.bill} />
      <SettleSheet visible={settling} onClose={() => setSettling(false)} personId={row.swOnly ? undefined : row.personId} />
    </View>
  );
}

/** A group: your net in it, each member's balance with Settle up, Add expense in the group, and its expenses. */
export function UdhariGroup({ params }: { ctx: LifeOSContext; params: Record<string, string> }) {
  const os = useOS();
  const router = useRouter();
  const { t, style } = useLayout();
  const id = params.group ?? '';
  const d = useLive((o) => {
    const g = o.records.get(id);
    if (!g) return null;
    const members = groupBalances(o, id);
    return { title: g.title, members, net: Math.round(members.reduce((s, m) => s + m.amount, 0) * 100) / 100, records: groupRecords(o, id), memberIds: o.groups.members(id).map((m) => m.memberId) };
  }, [id]);
  const [adding, setAdding] = useState<{ bill?: ObjectRecord<BillData> | null } | null>(null);
  const [settling, setSettling] = useState<string | null | undefined>(undefined);
  if (!d) {
    return (
      <View style={{ flex: 1, backgroundColor: t.c.bg.ground }}>
        <ScrollView contentContainerStyle={style}>
          <ScreenHeader title="Not here" subtitle="Udhari" onBack={backOf(router)} />
          <EmptyState icon="people" line="That group isn’t here any more." bare />
        </ScrollView>
      </View>
    );
  }
  const fill = d.net > 0 ? blocks.lime : d.net < 0 ? blocks.pink : blocks.sky;
  // By month, as Splitwise lists them.
  const byMonth = d.records.map((r) => ({ key: r.key, group: format(new Date(`${r.date}T00:00:00`), 'MMMM yyyy'), title: r.title, sub: `${format(new Date(`${r.date}T00:00:00`), 'd MMM')} · ${r.sub}`, amount: r.amount, aside: r.aside, payment: r.payment, onPress: () => { if (r.route.startsWith('/entity/bill/')) { const b = os.records.get<BillData>(r.route.slice('/entity/bill/'.length)); if (b) setAdding({ bill: b }); } else router.push(r.route as never); } }));
  return (
    <View style={{ flex: 1, backgroundColor: t.c.bg.ground }}>
      <ScrollView contentContainerStyle={style}>
        <ScreenHeader title={d.title} subtitle="Udhari · group" onBack={backOf(router)} />
        <View style={{ padding: 20, borderRadius: 32, backgroundColor: fill, gap: 14 }}>
          <View style={{ flexDirection: 'row' }}>
            {d.memberIds.slice(0, 6).map((m, j) => (
              <View key={m} style={{ marginLeft: j ? -10 : 0, borderRadius: 18, borderWidth: 2, borderColor: fill }}>
                <Disc name={os.records.get(m)?.title ?? '?'} colorKey={m} size={32} />
              </View>
            ))}
          </View>
          <View>
            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: '700', letterSpacing: 0.9, color: INK }}>{d.net > 0 ? 'YOU ARE OWED, IN ALL' : d.net < 0 ? 'YOU OWE, IN ALL' : 'ALL SQUARE'}</Text>
            <Text style={{ fontSize: 44, lineHeight: 48, fontWeight: '700', letterSpacing: -1.8, color: INK }}>{os.format.currency(Math.round(Math.abs(d.net)))}</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <HeroButton title="Add expense" icon="plus" onPress={() => setAdding({})} />
            <HeroButton title="Settle up" icon="check" light onPress={() => setSettling(d.members[0]?.personId ?? null)} />
          </View>
        </View>

        <View style={{ gap: 8 }}>
          <SectionHead title="Balances" sub="each person with you, in this group" />
          {d.members.length ? (
            <View style={{ paddingHorizontal: 16, paddingVertical: 4, borderRadius: 24, backgroundColor: t.c.bg.tile }}>
              {d.members.map((m, i) => (
                <View key={m.personId} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderColor: t.c.line }}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`${m.name}, open`} onPress={() => router.push(`/board/udhari/friend?person=${encodeURIComponent(m.personId)}` as never)} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <Disc name={m.name} colorKey={m.personId} size={36} />
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '600' }}>{m.name}</Text>
                      <Text style={{ fontSize: 13, fontWeight: '600', color: m.amount > 0 ? blocks.lime : t.c.alert.coralText }}>{m.amount > 0 ? `owes you ${os.format.currency(Math.round(m.amount))}` : `you owe ${os.format.currency(Math.round(-m.amount))}`}</Text>
                    </View>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Settle up with ${m.name}`} onPress={() => setSettling(m.personId)} style={({ pressed }) => ({ height: 34, paddingHorizontal: 14, borderRadius: 999, justifyContent: 'center', backgroundColor: t.c.bg.tileRaised, opacity: pressed ? 0.85 : 1 })}>
                    <Text style={{ fontSize: 13, fontWeight: '700' }}>Settle up</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          ) : (
            <Text color="secondary" style={{ fontSize: 13 }}>Everyone is square in this group.</Text>
          )}
        </View>

        <View style={{ gap: 8 }}>
          <SectionHead title="Expenses" sub="newest first; tap one to change it" />
          {byMonth.length ? <GroupTiles items={byMonth} /> : <EmptyState icon="list" line="Nothing in this group yet." action="Add an expense" onAction={() => setAdding({})} bare />}
        </View>
      </ScrollView>
      <TopStrip />
      <ExpenseSheet visible={!!adding} onClose={() => setAdding(null)} groupId={id} bill={adding?.bill} />
      <SettleSheet visible={settling !== undefined} onClose={() => setSettling(undefined)} personId={settling ?? undefined} />
    </View>
  );
}
