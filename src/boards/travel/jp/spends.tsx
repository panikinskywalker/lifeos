import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import type { Party } from '@core/money/split';
import { useLive } from '@ui/hooks';
import { lookThrough, paidBackBy, spendRows, tripBalances, tripParties, type SpendRow, type TripData } from '@modules/travel';
import { Anim } from './kit';
import { C, TripHeader, TripScreen, tripRoutes, useShow } from './shell';
import { Bleed, card, CardHead, CAT_COLOR, CAT_ICON, catLabel, dayMonth, F, Face, faceColor, Ic, Label, PillButton, Seg, SwMark, today, useNames, useSw, useTrip, weekdayDay } from '../money';

/**
 * Every spend on the trip, to look through (23 Dec, Rutvij: "I'm not
 * understanding where all the money is going"): pick a person, a category and a
 * day, in any mix; for a person, what they paid or their share. The total and
 * what is still to pay follow, then who spent and paid, where it went, and the
 * spends themselves. Opened from anywhere that names a person or a category.
 */

const AMBER = '#FFB547';

export function SpendsScreen({ ctx, params }: { ctx: LifeOSContext; params: Record<string, string> }) {
  const trip = useTrip(params.trip);
  if (!trip) {
    return (
      <View style={{ flex: 1, backgroundColor: C.ink, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: C.mid, fontSize: 15, fontFamily: F.s }}>That trip isn’t here any more.</Text>
      </View>
    );
  }
  return <Spends ctx={ctx} trip={trip} params={params} />;
}

function Chip({ label, on, onPress, lead }: { label: string; on: boolean; onPress: () => void; lead?: React.ReactNode }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on }} onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: 7, height: 38, paddingHorizontal: 14, backgroundColor: on ? C.white : C.raised, borderRadius: 19 }}>
      {lead}
      <Text numberOfLines={1} style={{ color: on ? C.ink : C.white, fontSize: 14, lineHeight: 18, fontFamily: F.s }}>{label}</Text>
    </Pressable>
  );
}

function Spends({ trip, params }: { ctx: LifeOSContext; trip: ObjectRecord<TripData>; params: Record<string, string> }) {
  const router = useRouter();
  const show = useShow(trip);
  const names = useNames(trip);
  const parties = tripParties(trip);
  const [who, setWho] = useState<Party | null>(params.who ?? null);
  const [by, setBy] = useState<'share' | 'paid'>(params.by === 'paid' ? 'paid' : 'share');
  const [cat, setCat] = useState<string | null>(params.cat ?? null);
  const [day, setDay] = useState<string | null>(params.day ?? null);
  const [big, setBig] = useState(false);
  const [many, setMany] = useState(false);
  const d = useLive((os) => {
    const t = os.records.get<TripData>(trip.id) ?? trip;
    return { rows: spendRows(os, t), net: tripBalances(os, t).net, back: paidBackBy(os, t) };
  }, [trip.id, trip.version]);
  const n = (p: Party) => names[p] ?? 'Someone';
  const whose = (p: Party) => (p === 'me' ? 'Your' : `${n(p)}’s`);
  const t0 = today();
  const sw = useSw(trip.id);
  const r = lookThrough(d.rows, { who, by, cat, day });
  const cats = Object.entries(r.cats).sort((a, b) => b[1] - a[1]);
  const catSum = cats.reduce((a, [, v]) => a + v, 0) || 1;
  const days = [...new Set(d.rows.flatMap((x) => x.days.map(([k]) => k)))].filter((k) => k <= t0).sort().reverse();
  const list = [...r.list].sort((a, b) => (big ? b.inr + b.toPay - a.inr - a.toPay : b.row.date.localeCompare(a.row.date)));
  const shown = many ? list : list.slice(0, 25);
  const everyone = [...parties, ...Object.keys(r.people).filter((p) => !parties.includes(p))];
  const filtered = !!(who || cat || day);
  const what = [who ? (by === 'paid' ? `${n(who)} paid` : `${whose(who)} share`) : 'Everyone', cat ? catLabel(cat) : null, day ? (day === t0 ? 'today' : weekdayDay(day)) : 'whole trip'].filter(Boolean).join(' · ');
  const line = (x: SpendRow) => {
    const paid = Object.keys(x.paid).map(n);
    const on = Object.keys({ ...x.share, ...x.owe });
    const f = on.length === parties.length && on.length > 1 ? 'everyone' : on.map((p) => (p === 'me' ? 'you' : n(p))).join(', ');
    return [paid.length ? `${paid.length > 1 && paid.length === parties.length ? 'Everyone' : paid.join(' and ')} paid` : x.inr > 0.5 ? 'paid, not said by whom' : 'booked', f ? `for ${f}` : null].filter(Boolean).join(' · ');
  };
  return (
    <TripScreen tripId={trip.id} active="money">
      <TripHeader trip={trip} label="Spends" />

      <Anim k="jr" delay={110} style={{ gap: 10 }}>
        <Label>WHO</Label>
        <Bleed>
          <Chip label="Everyone" on={!who} onPress={() => setWho(null)} />
          {parties.map((p) => <Chip key={p} label={n(p)} on={who === p} onPress={() => setWho(who === p ? null : p)} lead={<Face name={n(p)} color={faceColor(parties, p)} size={24} font={9} />} />)}
        </Bleed>
        {who ? <Seg options={[{ value: 'share', label: `${whose(who)} share` }, { value: 'paid', label: `What ${who === 'me' ? 'you' : n(who)} paid` }]} value={by} onChange={setBy} /> : null}
        <Label>WHEN</Label>
        <Bleed>
          <Chip label="Whole trip" on={!day} onPress={() => setDay(null)} />
          {days[0] === t0 ? null : trip.data.startDate && t0 >= trip.data.startDate ? <Chip label="Today" on={day === t0} onPress={() => setDay(day === t0 ? null : t0)} /> : null}
          {days.map((k) => <Chip key={k} label={k === t0 ? 'Today' : dayMonth(k)} on={day === k} onPress={() => setDay(day === k ? null : k)} />)}
        </Bleed>
      </Anim>

      <Anim k="jr" delay={170}>
        <View style={{ ...card, padding: 18 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text numberOfLines={2} style={{ flex: 1, color: C.mid, fontSize: 13, lineHeight: 17, fontFamily: F.s }}>{what}</Text>
            {filtered ? <PillButton label="Clear" icon="x" h={34} onPress={() => { setWho(null); setCat(null); setDay(null); }} /> : null}
          </View>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: C.white, fontSize: 40, lineHeight: 46, letterSpacing: -1.4, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{show(r.total)}</Text>
          <Text style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: F.m }}>
            {`${list.length} ${list.length === 1 ? 'spend' : 'spends'}`}
            {r.toPay > 0.5 ? <Text style={{ color: AMBER, fontFamily: F.s }}>{` · ${show(r.toPay)} still to pay`}</Text> : null}
          </Text>
        </View>
      </Anim>

      <Anim k="jr" delay={230}>
        <View style={{ ...card, gap: 4 }}>
          <CardHead title="By person" sub={[cat ? catLabel(cat) : 'Everything', day ? (day === t0 ? 'today' : dayMonth(day)) : 'whole trip'].join(' · ')} />
          <PeopleTable people={r.people} parties={everyone} faces={parties} n={n} show={show} on={who} onPick={(p) => setWho(who === p ? null : p)} net={cat || day ? null : d.net} back={d.back} />
        </View>
      </Anim>

      {cats.length ? (
        <Anim k="jr" delay={290}>
          <View style={{ ...card, gap: 4 }}>
            <CardHead title="By category" sub="Tap one to see only that" />
            {cats.map(([c, v]) => {
              const on = cat === c;
              return (
                <Pressable key={c} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`${catLabel(c)}, ${show(v)}`} onPress={() => { setCat(on ? null : c); setMany(false); }} style={{ gap: 7, minHeight: 50, justifyContent: 'center', paddingHorizontal: 10, marginHorizontal: -10, borderRadius: 16, backgroundColor: on ? C.raised : 'transparent', opacity: cat && !on ? 0.5 : 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Ic n={CAT_ICON[c] ?? 'file'} size={15} color={CAT_COLOR[c] ?? CAT_COLOR.other} />
                    <Text numberOfLines={1} style={{ flex: 1, color: C.white, fontSize: 15, lineHeight: 20, fontFamily: F.s }}>{catLabel(c)}</Text>
                    <Text style={{ color: C.mid, fontSize: 13, fontVariant: ['tabular-nums'], fontFamily: F.m }}>{`${Math.round((v / catSum) * 100)}%`}</Text>
                    <Text style={{ minWidth: 84, textAlign: 'right', color: C.white, fontSize: 15, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{show(v)}</Text>
                  </View>
                  <View style={{ height: 4, borderRadius: 2, backgroundColor: C.line }}>
                    <View style={{ width: `${Math.max(1, (v / (cats[0]![1] || 1)) * 100)}%`, height: 4, borderRadius: 2, backgroundColor: CAT_COLOR[c] ?? CAT_COLOR.other }} />
                  </View>
                </Pressable>
              );
            })}
          </View>
        </Anim>
      ) : null}

      <Anim k="jr" delay={350}>
        <View style={{ ...card, gap: 2 }}>
          <CardHead title="Spends" sub={what} right={list.length > 1 ? <PillButton label={big ? 'Biggest' : 'Newest'} h={34} a11y={`Sorted by ${big ? 'biggest' : 'newest'}. Change`} onPress={() => setBig(!big)} /> : undefined} />
          {!list.length ? <Text style={{ color: C.mid, fontSize: 13, lineHeight: 18, paddingVertical: 8, fontFamily: F.r }}>Nothing here for this mix. Clear one to see more.</Text> : null}
          {shown.map(({ row: x, f, inr, toPay }) => {
            const whole = (x.inr || x.toPay) * f;
            const main = inr > 0.005 ? inr : toPay;
            return (
              <Pressable key={x.id} accessibilityRole="button" accessibilityHint={x.booking ? 'Opens the booking' : 'Opens how it split'} onPress={() => router.push(x.booking ? tripRoutes.booking(x.id) : tripRoutes.bill(x.id))} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 62, paddingVertical: 6, opacity: pressed ? 0.75 : 1 })}>
                <View style={{ justifyContent: 'center', alignItems: 'center', flexShrink: 0, width: 36, height: 36, backgroundColor: C.raised, borderRadius: 18 }}>
                  <Ic n={x.receipt ? 'receipt' : CAT_ICON[x.cat] ?? 'file'} size={16} color={x.receipt ? C.lime : C.mid} />
                </View>
                <View style={{ flex: 1, gap: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: F.s }}>{x.title}</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ flexShrink: 1, color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: F.m }}>{`${dayMonth(x.date)} · ${line(x)}`}</Text>
                    {sw.at[x.id]?.k === 'sent' ? <SwMark s={sw.at[x.id]} when={sw.when} /> : null}
                  </View>
                  {sw.at[x.id]?.k !== 'sent' ? <SwMark s={sw.at[x.id]} when={sw.when} /> : null}
                  {toPay > 0.5 && inr > 0.005 ? <Text numberOfLines={1} style={{ color: AMBER, fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{`${show(toPay)} still to pay`}</Text> : null}
                </View>
                <View style={{ alignItems: 'flex-end', gap: 1, flexShrink: 0 }}>
                  <Text style={{ color: inr > 0.005 ? C.white : AMBER, fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{show(main)}</Text>
                  {inr <= 0.005 ? <Text style={{ color: AMBER, fontSize: 11, lineHeight: 14, fontFamily: F.s }}>to pay</Text> : Math.abs(whole - main) > 0.5 ? <Text style={{ color: C.mid, fontSize: 11, lineHeight: 14, fontVariant: ['tabular-nums'], fontFamily: F.m }}>{`of ${show(whole)}`}</Text> : null}
                </View>
              </Pressable>
            );
          })}
          {list.length > shown.length ? (
            <Pressable accessibilityRole="button" onPress={() => setMany(true)} style={{ minHeight: 44, justifyContent: 'center', alignItems: 'center' }}>
              <Text style={{ color: C.lime, fontSize: 13, fontFamily: F.s }}>{`Show all ${list.length}`}</Text>
            </Pressable>
          ) : null}
        </View>
      </Anim>
    </TripScreen>
  );
}

/**
 * Each person's share and what they paid, side by side. Under the name: over the
 * whole trip, what they owe or get back now (paybacks counted); over a part of
 * it, how much more or less than their share they paid.
 */
export function PeopleTable({ people, parties, faces, n, show, on, onPick, net, back }: { back?: Record<Party, number>; people: Record<Party, { share: number; paid: number }>; parties: Party[]; faces: Party[]; n: (p: Party) => string; show: (inr: number, compact?: boolean) => string; on?: Party | null; onPick: (p: Party) => void; net: Record<Party, number> | null }) {
  const cell = (v: string, dim?: boolean) => <Text numberOfLines={1} adjustsFontSizeToFit style={{ width: 76, textAlign: 'right', color: dim ? C.mid : C.white, fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{v}</Text>;
  const backs = Object.entries(back ?? {}).filter(([, v]) => v > 0.5);
  const all = parties.reduce((a, p) => ({ share: a.share + (people[p]?.share ?? 0), paid: a.paid + (people[p]?.paid ?? 0) }), { share: 0, paid: 0 });
  return (
    <View>
      <View style={{ flexDirection: 'row', gap: 8, paddingBottom: 2 }}>
        <View style={{ flex: 1 }} />
        {['SHARE', 'PAID'].map((l) => <Text key={l} style={{ width: 76, textAlign: 'right', color: C.mid, fontSize: 11, lineHeight: 14, letterSpacing: 0.9, fontFamily: F.s }}>{l}</Text>)}
      </View>
      {parties.map((p) => {
        const x = people[p] ?? { share: 0, paid: 0 };
        const v = net ? net[p] ?? 0 : x.paid - x.share;
        const sub = !net && x.share < 0.5 && x.paid < 0.5 ? 'nothing here' : Math.abs(v) < 0.5 ? (net ? 'settled up' : `paid ${p === 'me' ? 'your' : 'their'} share`) : net ? `${v > 0 ? 'gets back' : p === 'me' ? 'owe' : 'owes'} ${show(Math.abs(v))}` : `paid ${show(Math.abs(v))} ${v > 0 ? 'more' : 'less'} than share`;
        return (
          <Pressable key={p} accessibilityRole="button" accessibilityState={{ selected: on === p }} accessibilityLabel={`${n(p)}, share ${show(x.share)}, paid ${show(x.paid)}, ${sub}`} onPress={() => onPick(p)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 54, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: 16, backgroundColor: on === p ? C.raised : 'transparent' }}>
            <Face name={n(p)} color={faceColor(faces, p)} size={32} font={12} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: F.s }}>{n(p)}</Text>
              <Text numberOfLines={2} style={{ color: v > 0.5 ? C.lime : C.mid, fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], fontFamily: F.m }}>{sub}</Text>
            </View>
            {cell(show(x.share))}
            {cell(show(x.paid), x.paid < 0.5)}
          </Pressable>
        );
      })}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, borderTopWidth: 1, borderTopColor: C.line }}>
        <Text style={{ flex: 1, color: C.mid, fontSize: 14, fontFamily: F.s }}>Everyone</Text>
        {cell(show(all.share))}
        {cell(show(all.paid))}
      </View>
      {net && backs.length ? <Text style={{ color: C.mid, fontSize: 12, lineHeight: 17, paddingBottom: 4, fontVariant: ['tabular-nums'], fontFamily: F.m }}>{`Paid back so far: ${backs.map(([p, v]) => `${n(p)} ${show(v)}`).join(', ')}. It counts towards who owes, not Paid.`}</Text> : null}
      {all.share - all.paid > 1 ? <Text style={{ color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: F.m }}>{`${show(all.share - all.paid)} paid on bookings has no payer yet, so it isn’t in anyone’s Paid. Open the booking to say who paid.`}</Text> : null}
    </View>
  );
}
