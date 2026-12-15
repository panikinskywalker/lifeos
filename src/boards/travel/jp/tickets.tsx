import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { ObjectRecord } from '@core/domain/types';
import { useOS } from '@ui/hooks';
import { useToast } from '@ui/kit';
import { rateFor, setTicketBooked, type TicketItem, type TripData } from '@modules/travel';
import { makeBill } from '@modules/finance';
import { C, tripRoutes } from './shell';
import { Anim, JP_SERIF, MONO, TopTabs } from './kit';
import { FillCard, Ico, openUrl, P, useAmt } from './bookparts';
import { MarkPaid } from './paysheet';

/**
 * Bookings › Tickets & reservations (the trip app's 券 section, 28 Nov): To
 * book and Booked, each a ticket: its colour band with the kind and a big
 * watermark character, a perforation, then when booking opens, the cost, what
 * to type into the form (copy it all), the links to book and Mark booked. A
 * booked one gets the 済 stamp.
 */

const BAND: Record<TicketItem['kind'], string> = { train: '#A9C4FF', bus: '#F6E27F', ticket: '#C9A7F5' };
const MARK: Record<TicketItem['kind'], string> = { train: '鉄', bus: '車', ticket: '券' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (iso: string) => `${new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short' })} ${Number(iso.slice(8))} ${MON[Number(iso.slice(5, 7)) - 1]}`;

export function TicketsSection({ trip, items }: { trip: ObjectRecord<TripData>; items: TicketItem[] }) {
  const [view, setView] = useState<'todo' | 'booked'>('todo');
  const todo = items.filter((x) => !x.booked);
  const done = items.filter((x) => x.booked);
  const list = view === 'booked' ? done : todo;
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 }}>
        <View style={{ width: 30, height: 30, borderRadius: 9, backgroundColor: C.vermilion, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: C.white, fontSize: 15, fontFamily: JP_SERIF, fontWeight: '800' }}>券</Text>
        </View>
        <Text style={{ color: C.white, fontSize: 20, lineHeight: 24, letterSpacing: -0.4, fontFamily: 'PlusJakartaSans_700Bold' }}>Tickets & reservations</Text>
      </View>
      <TopTabs options={[{ value: 'todo' as const, label: `To book · ${todo.length}` }, { value: 'booked' as const, label: `Booked · ${done.length}` }]} value={view} onChange={setView} />
      {list.length ? (
        list.map((x, i) => <Anim key={`${x.src}:${x.id}`} k="jr" delay={60 + i * 50}><TicketCard trip={trip} x={x} /></Anim>)
      ) : (
        <View style={{ padding: 24, borderRadius: 24, backgroundColor: C.tile, alignItems: 'center' }}>
          <Text style={{ color: C.mid, fontSize: 14, lineHeight: 20, textAlign: 'center', fontFamily: 'PlusJakartaSans_500Medium' }}>{view === 'booked' ? 'Nothing booked yet. Tap Mark booked on a ticket once you have it.' : 'Nothing left to book.'}</Text>
        </View>
      )}
    </View>
  );
}

function TicketCard({ trip, x }: { trip: ObjectRecord<TripData>; x: TicketItem }) {
  const os = useOS();
  const router = useRouter();
  const toast = useToast();
  const amt = useAmt(trip);
  const band = BAND[x.kind];
  const now = Date.now();
  const days = x.opensAt ? Math.ceil((x.opensAt - now) / 86_400_000) : null;
  const opens = x.opensAt == null ? null : days! <= 0 ? { text: 'Open now', hot: true } : { text: `${dayLabel(new Date(x.opensAt).toISOString().slice(0, 10))} · in ${days} day${days === 1 ? '' : 's'}`, hot: days! <= 7 };
  const when = [x.day ? dayLabel(x.day) : null, x.time].filter(Boolean).join(' · ') || 'any day of the trip';
  const [asking, setAsking] = useState(false);
  const people = [{ id: 'me', name: 'You' }, ...(trip.data.personIds ?? []).map((id) => ({ id, name: (os.records.get(id)?.title ?? 'Someone').split(' ')[0]! }))];
  const currency = x.cost?.currency ?? trip.data.localCurrency ?? 'INR';
  const guess = x.cost ? Math.round(x.cost.each ? x.cost.amount * people.length : x.cost.amount) : 0;
  // Mark booked asks what it cost and who paid (the app's 済 sheet), so Money and Settle up count it.
  const book = (on: boolean) => {
    if (on) return setAsking(true);
    const undo = setTicketBooked(os, x, false);
    toast.show({ message: 'Back to To book', icon: 'check', undo });
  };
  const saveBooked = ({ amount, payer, settle }: { amount: number; payer: string; settle: boolean }) => {
    setAsking(false);
    const undoBooked = setTicketBooked(os, x, true);
    const bill = settle && amount > 0 ? makeBill(os, x.title, { amount, currency, rate: rateFor(trip, currency) ?? undefined, date: new Date().toISOString().slice(0, 10), category: x.kind === 'ticket' ? 'fun' : 'transport', split: { payers: { [payer]: amount }, method: 'equal', shares: Object.fromEntries(people.map((p) => [p.id, 1])) }, tripId: trip.id, groupId: trip.data.groupId }) : null;
    toast.show({ message: bill ? 'Marked booked · in Settle up' : 'Marked booked', icon: 'check', undo: () => { undoBooked(); if (bill) os.records.delete(bill.id, 'user'); } });
  };
  type Tile = { k: string; v: string; hot?: boolean; wide?: boolean };
  const tiles = ([
    opens && !x.booked ? { k: 'Booking opens', v: opens.text, hot: opens.hot } : null,
    x.cost ? { k: 'Cost', v: `${x.cost.estimate ? '≈ ' : ''}${amt.fmt(x.cost.amount, x.cost.currency)}${x.cost.each ? ' each' : ''}` } : null,
    x.booked ? { k: 'Status', v: 'Booked' } : null,
    x.reference ? { k: 'Reference', v: x.reference, wide: true } : null,
  ] as Array<Tile | null>).filter((t): t is Tile => !!t);
  return (
    <>
    <MarkPaid booked visible={asking} onClose={() => setAsking(false)} title={x.title} left={guess} currency={currency} people={people} fmt={(n) => amt.fmt(n, currency)} onSave={saveBooked} />
    <View style={{ borderRadius: 24, overflow: 'hidden', backgroundColor: C.tile }}>
      <View style={{ padding: 16, paddingBottom: 14, gap: 5, backgroundColor: band, overflow: 'hidden' }}>
        <Text pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', right: -4, bottom: -26, fontSize: 92, lineHeight: 100, color: 'rgba(11,11,13,0.12)', fontFamily: JP_SERIF, fontWeight: '800' }}>{MARK[x.kind]}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
          <Ico p={x.kind === 'bus' ? P.bus! : x.kind === 'train' ? P.train! : P.ticket!} size={15} color="rgba(11,11,13,0.75)" />
          <Text style={{ color: 'rgba(11,11,13,0.75)', fontSize: 11, letterSpacing: 1.1, fontFamily: MONO }}>{x.label.toUpperCase()}</Text>
        </View>
        <Text style={{ color: C.ink, fontSize: 19, lineHeight: 24, letterSpacing: -0.3, fontFamily: 'PlusJakartaSans_800ExtraBold', paddingRight: x.booked ? 56 : 0 }}>{x.title}</Text>
        <Text style={{ color: 'rgba(11,11,13,0.78)', fontSize: 13, fontFamily: 'PlusJakartaSans_600SemiBold' }}>{when}</Text>
        {x.booked ? (
          <Anim k="jstamp" style={{ position: 'absolute', right: 14, top: 12, width: 50, height: 50, borderRadius: 25, borderWidth: 2.5, borderColor: C.ink, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '-10deg' }] }}>
            <Text style={{ color: C.ink, fontSize: 20, fontFamily: JP_SERIF, fontWeight: '800' }}>済</Text>
          </Anim>
        ) : null}
      </View>
      {/* The perforation: a dotted tear line with a notch cut each side. */}
      <View style={{ height: 0, marginHorizontal: 14, borderTopWidth: 2, borderStyle: 'dotted', borderColor: 'rgba(255,255,255,0.16)' }}>
        <View style={{ position: 'absolute', left: -22, top: -9, width: 16, height: 16, borderRadius: 8, backgroundColor: C.ink }} />
        <View style={{ position: 'absolute', right: -22, top: -9, width: 16, height: 16, borderRadius: 8, backgroundColor: C.ink }} />
      </View>
      <View style={{ padding: 16, gap: 12 }}>
        {tiles.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {tiles.map((t) => (
              <View key={t.k} style={{ flexBasis: t.wide ? '100%' : '47%', flexGrow: 1, padding: 10, paddingHorizontal: 12, borderRadius: 14, backgroundColor: t.hot ? 'rgba(255,92,71,0.18)' : C.raised, gap: 2 }}>
                <Text style={{ color: t.hot ? '#FF8A7A' : C.mid, fontSize: 10, letterSpacing: 1, fontFamily: MONO }}>{t.k.toUpperCase()}</Text>
                <Text style={{ color: t.hot ? '#FF8A7A' : C.white, fontSize: 14, lineHeight: 19, fontFamily: t.k === 'Reference' ? MONO : 'PlusJakartaSans_700Bold' }}>{t.v}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {x.fill && !x.booked ? <FillCard rows={x.fill} note={x.fillNote} title={x.title} compact /> : x.note ? <Text style={{ color: C.mid, fontSize: 13, lineHeight: 19, fontFamily: 'PlusJakartaSans_500Medium' }} numberOfLines={4}>{x.note}</Text> : null}
        {x.src === 'journey' && x.day ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`Open the travel day, ${dayLabel(x.day)}`} onPress={() => router.push(tripRoutes.day(trip.id, x.day!, 'travel'))} style={({ pressed }) => ({ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingHorizontal: 12, borderRadius: 15, backgroundColor: 'rgba(169,196,255,0.14)', transform: [{ scale: pressed ? 0.96 : 1 }] })}>
            <Ico p={P.pin!} size={13} color="#A9C4FF" />
            <Text style={{ color: '#A9C4FF', fontSize: 12, fontFamily: 'PlusJakartaSans_700Bold' }}>{`From the travel day · ${dayLabel(x.day)}`}</Text>
          </Pressable>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {!x.booked ? x.links.map((l) => <Act key={l.url} label={l.label} icon={P.ticket!} bg={C.lime} fg={C.ink} onPress={() => openUrl(l.url)} />) : null}
          {x.src === 'booking' ? null : x.booked ? <Act label="Not booked yet" bg={C.raised} fg={C.mid} onPress={() => book(false)} /> : <Act label="Mark booked" icon={P.check!} bg="rgba(215,245,92,0.16)" fg={C.lime} onPress={() => book(true)} />}
        </View>
      </View>
    </View>
    </>
  );
}

function Act({ label, icon, bg, fg, onPress }: { label: string; icon?: (typeof P)[string]; bg: string; fg: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 7, height: 40, paddingHorizontal: 15, borderRadius: 20, backgroundColor: bg, transform: [{ scale: pressed ? 0.95 : 1 }] })}>
      {icon ? <Ico p={icon} size={15} color={fg} /> : null}
      <Text numberOfLines={1} style={{ color: fg, fontSize: 13, fontFamily: 'PlusJakartaSans_700Bold' }}>{label}</Text>
    </Pressable>
  );
}

/** Stays · Tickets · Flights: chips at the top of Bookings that scroll to each part. */
export function JumpBar({ items, onJump }: { items: Array<{ key: string; mark: string; label: string; n: number }>; onJump: (key: string) => void }) {
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {items.map((it) => (
        <Pressable key={it.key} accessibilityRole="button" accessibilityLabel={`Go to ${it.label}`} onPress={() => onJump(it.key)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingLeft: 8, paddingRight: 14, borderRadius: 20, backgroundColor: C.tile, transform: [{ scale: pressed ? 0.95 : 1 }] })}>
          <View style={{ width: 24, height: 24, borderRadius: 7, backgroundColor: C.vermilion, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: C.white, fontSize: 12, fontFamily: JP_SERIF, fontWeight: '800' }}>{it.mark}</Text>
          </View>
          <Text style={{ color: C.white, fontSize: 14, fontFamily: 'PlusJakartaSans_600SemiBold' }}>{it.label}</Text>
          {it.n ? (
            <View style={{ minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: C.white, fontSize: 11, fontFamily: 'PlusJakartaSans_700Bold' }}>{it.n}</Text>
            </View>
          ) : null}
        </Pressable>
      ))}
    </View>
  );
}
