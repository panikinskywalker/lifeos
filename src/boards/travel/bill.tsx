// own-glyphs: this screen draws the trip template's inline icons (JP-Parts), not the kit's icon set.
import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import { owedOf, type Party } from '@core/money/split';
import { useLive } from '@ui/hooks';
import { useToast } from '@ui/kit';
import { billInr, makePayment, type BillData } from '@modules/finance';
import { addInstalment, chargesFor, nightsOf, paidBackOn, paidSoFar, stopMark, tieCharge, tripParties, type StopData, type TripData } from '@modules/travel';
import { Anim, JP_SERIF, MONO } from './jp/kit';
import { openFileOnPhone } from './jp/files';
import { C, isJapan, money, symOf, TripScreen, tripRoutes, useShow, goTrip } from './jp/shell';
import { catLabel, CAT_ICON, dayMonth, F, Face, faceColor, Ic, Label, LimePill, SwMark, today, useNames, useSw, weekdayDay } from './money';

/**
 * A Bill's page, drawn to JP-Bill: how one spend was split, Splitwise's way.
 * When and what, its amount and the ₹ value fixed when saved (change it to
 * what the card charged), who paid, the method and each person's share (with
 * the receipt's lines when it came from a photo), what it did to each balance,
 * the bank payment, receipt and booking it is linked to; edit, or delete with
 * Undo, and questions for the copilot. A payback gets the same page, simpler.
 */

const PINK = '#FF8A95';
const METHODS: Array<{ value: string; label: string }> = [
  { value: 'equal', label: 'Equally' },
  { value: 'exact', label: 'Exact' },
  { value: 'percent', label: '%' },
  { value: 'shares', label: 'Shares' },
  { value: 'adjust', label: 'Adjust' },
];

/** The receipt's lines, as Split a receipt keeps them in the notes: "name (en) ×2 · ¥1,350 · You, Asha". */
function receiptLines(notes: string | undefined): Array<{ name: string; local?: string; price: string; value: number; who: string[] }> {
  return (notes ?? '')
    .split('\n')
    .map((l) => l.split(' · '))
    .filter((x) => x.length === 3)
    .map(([raw, price, who]) => {
      const m = /^(.*?)(?: \((.*)\))?( ×\d+)?$/.exec(raw!.trim());
      const name = m?.[2] ? `${m[2]}${m[3] ?? ''}` : raw!.trim();
      return { name, local: m?.[2] ? m[1] : undefined, price: price!.trim(), value: Number(price!.replace(/[^\d.]/g, '')) || 0, who: who!.split(',').map((s) => s.trim()).filter(Boolean) };
    });
}

export function BillScreen({ ctx, params }: { ctx: LifeOSContext; params: Record<string, string> }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const d = useLive(
    (os) => {
      const b = os.records.get<BillData>(params.bill ?? '');
      if (b?.object !== 'bill') return null;
      const trip = b.data.tripId ? os.records.get<TripData>(b.data.tripId) : null;
      const t = trip?.object === 'trip' ? trip : null;
      const event = b.data.eventId ? os.records.get(b.data.eventId) : null;
      // The bank's record of what you paid: Your payment, or a payment tied in To check or by hand (`pays`).
      const paidBy = os.links.forEntity(b.id, 'pays').find((l) => l.other.object === 'transaction');
      const txn = b.data.transactionId ? os.records.get(b.data.transactionId) : paidBy ? os.records.get(paidBy.other.id) : null;
      const night = t ? nightsOf(os, t).find((x) => x.day === b.data.date) : null;
      const stop = night?.stopId ? os.records.get<StopData>(night.stopId) : null;
      return { b, trip: t, event: event ?? null, txn: txn ?? null, stop: stop ?? null };
    },
    [params.bill],
  );
  const tripNames = useNames(d?.trip ?? null);
  const back = () => (router.canGoBack() ? router.back() : d?.trip ? goTrip(router, tripRoutes.money(d.trip.id, 'settle')) : router.replace(tripRoutes.travel));
  if (!d) {
    return (
      <View style={{ flex: 1, backgroundColor: C.ink, alignItems: 'center', justifyContent: 'center', gap: 14, paddingTop: insets.top }}>
        <Text style={{ color: C.mid, fontSize: 15, fontFamily: F.s }}>That spend isn’t here any more.</Text>
        <Pressable accessibilityRole="button" onPress={back} style={{ height: 36, paddingHorizontal: 14, borderRadius: 999, backgroundColor: C.raised, justifyContent: 'center' }}>
          <Text style={{ color: C.white, fontSize: 13, fontFamily: F.s }}>Back</Text>
        </Pressable>
      </View>
    );
  }
  return <Bill ctx={ctx} d={d} tripNames={tripNames} back={back} />;
}

function Bill({ ctx, d, tripNames, back }: { ctx: LifeOSContext; d: { b: ObjectRecord<BillData>; trip: ObjectRecord<TripData> | null; event: ObjectRecord | null; txn: ObjectRecord | null; stop: ObjectRecord<StopData> | null }; tripNames: Record<string, string>; back: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const show = useShow(d.trip);
  const sw = useSw(d.trip?.id);
  const [inrText, setInrText] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  /** Typing a payment toward the bill (paid over time), or a payback from one person toward it. */
  const [typing, setTyping] = useState<{ k: 'inst' } | { k: 'back'; p: Party } | null>(null);
  const [typed, setTyped] = useState('');
  const [via, setVia] = useState(1);
  const { b, trip } = d;
  const backs = useLive((os) => paidBackOn(os, d.b), [d.b.id, d.b.version]);
  const charges = useLive((os) => (picking ? chargesFor(os, d.b.id) : []), [picking, d.b.id]);
  const pick = (txId: string, title: string) => {
    const undo = tieCharge(ctx, txId, b.id);
    setPicking(false);
    if (undo) toast.show({ message: `Tied to ${title} · only your share counts`, icon: 'check', undo });
  };
  const parties = trip ? tripParties(trip) : ['me'];
  const n = (p: Party) => tripNames[p] ?? (p === 'me' ? 'You' : 'Someone');
  const cur = b.data.currency;
  const owed = owedOf(b.data.amount, b.data.split);
  const inr = billInr(b.data) || (trip && cur === trip.data.localCurrency && trip.data.fxRate ? b.data.amount * trip.data.fxRate : 0);
  const f = b.data.amount ? inr / b.data.amount : 0;
  const people = [...new Set([...Object.keys(b.data.split.payers), ...Object.keys(owed).filter((p) => (owed[p] ?? 0) > 0.005)])].sort((x, y) => parties.indexOf(x) - parties.indexOf(y));
  const payers = Object.entries(b.data.split.payers).filter(([, v]) => v > 0);
  const payer = payers[0]?.[0] ?? 'me';
  const payment = b.data.kind === 'payment';
  const lines = receiptLines(b.data.notes);
  const fromReceipt = !!b.data.receipt || lines.length > 0;
  const sum = Object.values(owed).reduce((a, v) => a + v, 0);
  const japan = trip ? isJapan(trip) : false;
  const color = (p: Party) => faceColor(parties, p);
  const del = () => {
    ctx.records.delete(b.id, 'user');
    back();
    toast.show({ message: payment ? 'Payback deleted' : 'Spend deleted', icon: 'trash', undo: () => void ctx.records.restore(b.id) });
  };
  const edit = () => trip && router.push({ pathname: '/module/[id]/[page]', params: { id: 'travel', page: 'spend', trip: trip.id, bill: b.id } } as never);
  const equally = () => {
    if (b.data.split.method === 'equal') return;
    const prev = b.data;
    const who = Object.keys(owed).filter((p) => (owed[p] ?? 0) > 0.005);
    ctx.records.update<BillData>(b.id, { data: { split: { ...b.data.split, method: 'equal', shares: Object.fromEntries(who.map((p) => [p, 1])) } } }, 'user');
    toast.show({ message: `Split equally among ${who.length}`, icon: 'check', undo: () => void ctx.records.update<BillData>(b.id, { data: prev }, 'user') });
  };
  const saveInr = () => {
    const v = Number((inrText ?? '').replace(/[^\d.]/g, ''));
    if (v > 0 && Math.abs(v - inr) > 0.005) {
      const prev = { inr: b.data.inr };
      ctx.records.update<BillData>(b.id, { data: { inr: v } }, 'user');
      toast.show({ message: '₹ value changed', icon: 'check', undo: () => void ctx.records.update<BillData>(b.id, { data: prev }, 'user') });
    }
    setInrText(null);
  };
  const method = b.data.split.method;
  const live = Object.keys(owed).filter((p) => (owed[p] ?? 0) > 0.005);
  const totalShares = Object.values(b.data.split.shares).reduce((a, v) => a + (Number(v) || 0), 0);
  const how = method === 'equal' ? `Split equally among ${live.length}: ${money(b.data.amount / Math.max(1, live.length), cur)} each.` : method === 'exact' ? (lines.length ? `Exact amounts, from the receipt’s ${lines.length} ${lines.length === 1 ? 'item' : 'items'}: each line went to who had it.` : 'Exact amounts for each person.') : method === 'percent' ? 'By percent of the whole.' : method === 'shares' ? `By shares: ${totalShares} in all, ${money(b.data.amount / Math.max(1, totalShares), cur)} a share.` : 'Equal parts, with adjustments on top.';
  const detail = (p: Party): Array<[string, string]> => {
    if (lines.length) {
      return lines
        .filter((l) => l.who.includes(n(p)))
        .map((l) => [`${l.name}${l.local ? ` ${l.local}` : ''}${l.who.length === 2 ? ', half' : l.who.length > 2 ? ` 1 of ${l.who.length}` : ''}`, money(l.value / l.who.length, cur)] as [string, string]);
    }
    const s = Number(b.data.split.shares[p] ?? 0);
    if (method === 'shares') return [[`${s} ${s === 1 ? 'share' : 'shares'} of ${totalShares}`, '']];
    if (method === 'percent') return [[`${s}%`, '']];
    if (method === 'adjust' && s) return [[`${s > 0 ? '+' : ''}${money(s, cur)} adjusted`, '']];
    return [];
  };
  const head = payment ? 'A PAYBACK' : 'A SPEND';
  const soFar = paidSoFar(b.data);
  const toPay = Math.max(0, b.data.amount - soFar);
  const left = (p: Party) => Math.max(0, (owed[p] ?? 0) - (backs[p] ?? 0));
  const VIA = ['UPI', 'Cash', 'Bank transfer', 'Card'];
  const close = () => { setTyping(null); setTyped(''); };
  const saveTyped = (value?: number) => {
    const v = value ?? Number(typed.replace(/[^\d.]/g, ''));
    if (!typing || !(v > 0)) return toast.show({ message: 'Type the amount first', icon: 'info' });
    if (typing.k === 'inst') {
      const undo = addInstalment(ctx, b.id, v, b.data.instalments ? today() : b.data.date);
      const after = (b.data.instalments ? toPay : b.data.amount) - v;
      toast.show({ message: after > 0.005 ? `${money(v, cur)} paid · ${money(after, cur)} still to pay` : 'Paid in full', icon: 'check', undo });
    } else {
      const p = typing.p;
      const r = makePayment(ctx, p, payer, v, { date: today(), tripId: trip?.id, groupId: trip?.data.groupId, name: n, currency: cur, rate: cur === 'INR' ? undefined : b.data.rate ?? (f || undefined), notes: `Paid by ${VIA[via]}, outside the app`, forBill: b.id });
      toast.show({ message: `${n(p)} paid back ${money(v, cur)} · ${left(p) - v > 0.5 ? `${money(left(p) - v, cur)} left` : 'settled for this'}`, icon: 'check', undo: () => ctx.records.delete(r.id, 'user') });
    }
    close();
  };
  const typeRow = (allLabel: string | null, all: number) => (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {allLabel ? (
          <Pressable accessibilityRole="button" onPress={() => saveTyped(all)} style={{ justifyContent: 'center', height: 34, paddingHorizontal: 12, backgroundColor: C.lime, borderRadius: 17 }}>
            <Text style={{ color: C.ink, fontSize: 13, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{allLabel}</Text>
          </Pressable>
        ) : null}
        <TextInput value={typed} onChangeText={setTyped} onSubmitEditing={() => saveTyped()} keyboardType="decimal-pad" placeholder={allLabel ? 'Other amount' : `Amount, ${cur}`} placeholderTextColor="rgba(245,245,247,0.42)" accessibilityLabel="Amount" style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, height: 34, paddingHorizontal: 12, color: C.white, fontSize: 14, fontFamily: F.m, backgroundColor: C.ink, borderRadius: 17 }} />
        <Pressable accessibilityRole="button" onPress={() => saveTyped()} hitSlop={6}>
          <Text style={{ color: C.lime, fontSize: 13, fontFamily: F.s }}>Save</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Cancel" onPress={close} hitSlop={6}>
          <Ic n="x" size={14} color={C.mid} />
        </Pressable>
      </View>
      {typing?.k === 'back' ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {VIA.map((m, i) => (
            <Pressable key={m} accessibilityRole="button" accessibilityState={{ selected: i === via }} onPress={() => setVia(i)} style={{ justifyContent: 'center', height: 30, paddingHorizontal: 11, backgroundColor: i === via ? C.white : C.ink, borderRadius: 15 }}>
              <Text style={{ color: i === via ? C.ink : C.white, fontSize: 12, fontFamily: F.s }}>{m}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
  const mark = d.stop ? stopMark(d.stop, trip?.data.look) : null;
  const card = { gap: 10, padding: 16, backgroundColor: C.tile, borderRadius: 28 };
  const body = (
    <>
      <Anim k="jr" delay={110} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 12, paddingBottom: 4 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} style={{ justifyContent: 'center', alignItems: 'center', width: 44, height: 44, backgroundColor: C.raised, borderRadius: 22 }}>
          <Ic n="left" size={18} />
        </Pressable>
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
          <Text style={{ color: C.mid, fontSize: 10, letterSpacing: 2, fontFamily: MONO }}>{japan ? `割り勘 · ${head}` : head}</Text>
          <Text numberOfLines={1} style={{ color: C.white, fontSize: 20, lineHeight: 24, fontFamily: F.b }}>{b.title}</Text>
        </View>
        <View style={{ justifyContent: 'center', alignItems: 'center', width: 44, height: 44, borderWidth: 2, borderColor: '#C99A6E', borderRadius: 22 }}>
          {mark ? <Text style={{ color: '#C99A6E', fontSize: 18, lineHeight: 22, fontFamily: japan ? JP_SERIF : F.x, fontWeight: '800' }}>{mark}</Text> : <Ic n={payment ? 'repeat' : CAT_ICON[b.data.category ?? 'other'] ?? 'file'} size={18} color="#C99A6E" />}
        </View>
      </Anim>

      <Anim k="jr" delay={170}>
        <View style={card}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Label>{[weekdayDay(b.data.date).toUpperCase(), payment ? 'PAYBACK' : catLabel(b.data.category).toUpperCase(), trip ? (trip.data.destination || trip.title).toUpperCase() : null].filter(Boolean).join(' · ')}</Label>
            <View style={{ flexGrow: 1 }} />
            {fromReceipt ? <LimePill h={26}>From a receipt</LimePill> : null}
          </View>
          <SwMark s={sw.at[d.b.id]} when={sw.when} words />
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: C.white, fontSize: 34, letterSpacing: -1, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{money(b.data.amount, cur)}</Text>
            <View style={{ flexGrow: 1 }} />
            {cur !== 'INR' ? (
              inrText == null ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Change the ₹ value" onPress={() => setInrText(String(Math.round(inr)))}>
                  <Text style={{ color: C.white, fontSize: 15, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{money(inr)}</Text>
                </Pressable>
              ) : (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ color: C.mid, fontSize: 15, fontFamily: F.b }}>₹</Text>
                  <TextInput autoFocus value={inrText} onChangeText={setInrText} onSubmitEditing={saveInr} keyboardType="decimal-pad" accessibilityLabel="₹ value" style={{ width: 90, color: C.white, fontSize: 15, fontFamily: F.b, padding: 0, borderBottomWidth: 1.5, borderBottomColor: C.lime }} />
                  <Pressable accessibilityRole="button" onPress={saveInr} hitSlop={8}>
                    <Text style={{ color: C.lime, fontSize: 13, fontFamily: F.s }}>Save</Text>
                  </Pressable>
                </View>
              )
            ) : null}
          </View>
          {cur !== 'INR' ? (
            <Text style={{ color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: F.r }}>
              {f ? `₹ value fixed when saved, at ${symOf(cur).trim()}1 = ₹${(b.data.rate ?? f).toFixed(4)} on ${dayMonth(b.data.date)}. ` : 'No rate saved yet, so it counts at today’s trip rate. '}
              <Text onPress={() => setInrText(String(Math.round(inr)))} style={{ color: C.lime, fontFamily: F.s }}>Change it to what the card charged.</Text>
            </Text>
          ) : null}
        </View>
      </Anim>

      {payment ? (
        <Anim k="jr" delay={230}>
          <View style={card}>
            <Label>WHO PAID WHOM</Label>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Face name={n(payer)} color={color(payer)} size={36} font={15} />
              <Ic n="right" color={C.lime} />
              <Face name={n(Object.keys(owed)[0] ?? 'me')} color={color(Object.keys(owed)[0] ?? 'me')} size={36} font={15} />
              <Text style={{ flexGrow: 1, flexShrink: 1, color: C.mid, fontSize: 13, fontFamily: F.r }}>{`${n(payer)} paid ${n(Object.keys(owed)[0] ?? 'me')} outside the app${b.data.notes ? ` · ${b.data.notes.replace(/, outside the app$/, '')}` : ''}. It moves both balances; it is nobody’s spend.`}</Text>
            </View>
          </View>
        </Anim>
      ) : (
        <>
          <Anim k="jr" delay={230}>
            <View style={card}>
              <Label>PAID BY</Label>
              {payers.map(([p, v]) => (
                <View key={p} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <Face name={n(p)} color={color(p)} size={36} font={15} />
                  <View style={{ flexGrow: 1, flexShrink: 1 }}>
                    <Text style={{ color: C.white, fontSize: 16, fontFamily: F.s }}>{n(p)}</Text>
                    <Text style={{ color: C.mid, fontSize: 13, fontFamily: F.r }}>{payers.length === 1 ? 'one payer · several can share paying' : `${payers.length} paid together`}</Text>
                  </View>
                  <Text style={{ color: C.white, fontSize: 16, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{money(v, cur)}</Text>
                </View>
              ))}
              {payers.length === 1 ? (
                b.data.instalments ? (
                  <View style={{ gap: 8, paddingTop: 4 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ color: C.white, fontSize: 14, fontFamily: F.s }}>Paid so far</Text>
                      <Text style={{ color: C.white, fontSize: 14, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{`${money(soFar, cur)} `}<Text style={{ color: C.mid, fontFamily: F.r }}>{`of ${money(b.data.amount, cur)}`}</Text></Text>
                    </View>
                    <View style={{ height: 6, borderRadius: 3, backgroundColor: C.raised, overflow: 'hidden' }}>
                      <View style={{ width: `${Math.min(100, (soFar / (b.data.amount || 1)) * 100)}%`, height: 6, backgroundColor: C.lime }} />
                    </View>
                    {b.data.instalments.map((x, i) => (
                      <View key={i} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                        <Text style={{ color: C.mid, fontSize: 12, fontFamily: F.r }}>{`${dayMonth(x.date)}${i === 0 ? ' · first payment' : ''}`}</Text>
                        <Text style={{ color: C.mid, fontSize: 12, fontVariant: ['tabular-nums'], fontFamily: F.r }}>{money(x.amount, cur)}</Text>
                      </View>
                    ))}
                    {typing?.k === 'inst' ? typeRow(toPay > 0 ? `All ${money(toPay, cur)}` : null, toPay) : (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={{ flexGrow: 1, flexShrink: 1, color: toPay > 0.005 ? '#FFB547' : C.lime, fontSize: 13, fontFamily: F.s }}>{toPay > 0.005 ? `${money(toPay, cur)} still to pay` : 'Paid in full'}</Text>
                        {toPay > 0.005 ? (
                          <Pressable accessibilityRole="button" onPress={() => setTyping({ k: 'inst' })}>
                            <LimePill h={28}>+ Add a payment</LimePill>
                          </Pressable>
                        ) : null}
                      </View>
                    )}
                    <Text style={{ color: C.mid, fontSize: 11, lineHeight: 15, fontFamily: F.r }}>Who owes whom counts the whole bill now. Your Money counts your share as each payment is made.</Text>
                  </View>
                ) : typing?.k === 'inst' ? (
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: C.mid, fontSize: 12, fontFamily: F.r }}>{`How much has ${n(payer) === 'You' ? 'you' : n(payer)} paid so far?`.replace('has you', 'have you')}</Text>
                    {typeRow(null, 0)}
                  </View>
                ) : (
                  <Pressable accessibilityRole="button" accessibilityLabel="Paid in parts: say how much is paid so far" onPress={() => setTyping({ k: 'inst' })} style={{ alignSelf: 'flex-start' }}>
                    <Text style={{ color: C.mid, fontSize: 12, fontFamily: F.r }}>Paid in full · <Text style={{ color: C.lime, fontFamily: F.s }}>paying it in parts?</Text></Text>
                  </Pressable>
                )
              ) : null}
            </View>
          </Anim>

          <Anim k="jr" delay={290}>
            <View style={card}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Label>HOW IT SPLIT</Label>
                <View style={{ flexGrow: 1 }} />
                <Text style={{ color: Math.abs(sum - b.data.amount) < 0.01 ? C.lime : C.coral, fontSize: 12, fontFamily: F.s }}>{Math.abs(sum - b.data.amount) < 0.01 ? `adds up to ${money(b.data.amount, cur)}` : `off by ${money(Math.abs(sum - b.data.amount), cur)}`}</Text>
              </View>
              <View accessibilityRole="tablist" style={{ flexDirection: 'row', padding: 4, backgroundColor: C.raised, borderRadius: 999 }}>
                {METHODS.map((m) => {
                  const on = m.value === method;
                  return (
                    <Pressable key={m.value} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityHint={on ? undefined : m.value === 'equal' ? 'Splits it equally now' : 'Opens the spend to change how it splits'} onPress={() => (on ? undefined : m.value === 'equal' ? equally() : edit())} style={{ justifyContent: 'center', alignItems: 'center', flexGrow: 1, flexShrink: 1, flexBasis: 0, height: 32, backgroundColor: on ? C.white : 'transparent', borderRadius: 999 }}>
                      <Text numberOfLines={1} style={{ color: on ? C.ink : C.mid, fontSize: 12, fontFamily: F.s }}>{m.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={{ color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: F.r }}>{how}</Text>
              {people.filter((p) => (owed[p] ?? 0) > 0.005).map((p) => (
                <View key={p} style={{ gap: 6, paddingVertical: 12, paddingHorizontal: 14, backgroundColor: C.raised, borderRadius: 20 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Face name={n(p)} color={color(p)} size={28} font={12} />
                    <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, fontFamily: F.s, flexGrow: 1, flexShrink: 1 }}>{n(p)}</Text>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={{ color: C.white, fontSize: 15, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{money(owed[p] ?? 0, cur)}</Text>
                      {cur !== 'INR' ? <Text style={{ color: C.mid, fontSize: 11, fontVariant: ['tabular-nums'], fontFamily: F.r }}>{money((owed[p] ?? 0) * f)}</Text> : null}
                    </View>
                  </View>
                  {payers.length === 1 && p !== payer ? (
                    typing?.k === 'back' && typing.p === p ? typeRow(left(p) > 0.005 ? `${money(left(p), cur)} · all of it` : null, left(p)) : (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 38 }}>
                        <Text style={{ flexGrow: 1, flexShrink: 1, color: left(p) > 0.005 ? (backs[p] ? '#FFB547' : C.mid) : C.lime, fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{backs[p] ? `Paid back ${money(backs[p]!, cur)} · ${left(p) > 0.005 ? `${money(left(p), cur)} left` : 'settled'}` : left(p) > 0.005 ? `owes ${n(payer) === 'You' ? 'you' : n(payer)}` : ''}</Text>
                        {left(p) > 0.005 ? (
                          <Pressable accessibilityRole="button" accessibilityLabel={`${n(p)} paid back`} onPress={() => { setTyping({ k: 'back', p }); setTyped(''); }}>
                            <LimePill h={26}>Paid back</LimePill>
                          </Pressable>
                        ) : null}
                      </View>
                    )
                  ) : null}
                  {detail(p).map(([l, v], i) => (
                    <View key={i} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                      <Text numberOfLines={1} style={{ flexShrink: 1, color: C.mid, fontSize: 12, lineHeight: 18, fontFamily: F.r }}>{l}</Text>
                      <Text style={{ color: C.mid, fontSize: 12, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: F.r }}>{v}</Text>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </Anim>
        </>
      )}

      <Anim k="jr" delay={350}>
        <View style={{ ...card, gap: 8 }}>
          <Label>WHAT IT DID TO BALANCES</Label>
          {people.map((p, i) => {
            const paid = (b.data.split.payers[p] ?? 0) * f;
            const share = (owed[p] ?? 0) * f;
            const net = paid - share;
            const their = p === 'me' ? 'your' : 'their';
            const sub = payment ? (paid > 0.005 ? `paid ${show(paid)} back` : `got ${show(share)} back`) : paid > 0.005 ? `paid ${show(paid)}, ${their} share ${show(share)}` : `owes ${n(payer) === 'You' ? 'you' : n(payer)} for ${their} share`;
            return (
              <React.Fragment key={p}>
                {i ? <View style={{ height: 1, backgroundColor: C.line }} /> : null}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
                  <Face name={n(p)} color={color(p)} size={28} font={12} />
                  <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
                    <Text style={{ color: C.white, fontSize: 15, fontFamily: F.s }}>{n(p)}</Text>
                    <Text numberOfLines={1} style={{ color: C.mid, fontSize: 12, fontFamily: F.r }}>{sub}</Text>
                  </View>
                  <Text style={{ color: net > 0.5 ? C.lime : net < -0.5 ? PINK : C.mid, fontSize: 15, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{Math.abs(net) < 0.5 ? 'even' : `${net > 0 ? '+' : ''}${show(net)}`}</Text>
                </View>
              </React.Fragment>
            );
          })}
          {!payment && owed.me ? (
            <Text style={{ color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: F.r }}>{payer === 'me' ? `Your spending on the trip counts ${show(owed.me * f)}, your share. The rest is what they borrowed until a payback.` : `Your spending on the trip counts ${show(owed.me * f)}, your share, which you owe ${n(payer)} until a payback.`}</Text>
          ) : null}
        </View>
      </Anim>

      <Anim k="jr" delay={410}>
        <View style={{ padding: 14, backgroundColor: C.tile, borderRadius: 28 }}>
          {[
            ...(d.txn || payer === 'me' ? [{ k: 'txn', icon: 'bank', color: '#8C9DFF', title: 'Your payment', sub: d.txn ? d.txn.title : 'not matched to your bank yet', pill: d.txn ? 'Same as' : payment ? null : picking ? 'Close' : 'Pick', go: d.txn ? () => router.push(`/entity/transaction/${d.txn!.id}` as never) : payment ? undefined : () => setPicking(!picking) }] : []),
            ...(fromReceipt ? [{ k: 'receipt', icon: 'receipt2', color: '#C99A6E', title: 'Receipt photo', sub: `${lines.length} ${lines.length === 1 ? 'item' : 'items'} read${b.data.receipt?.name ? ` · ${b.data.receipt.name}` : ''}`, pill: b.data.receipt ? 'Open' : null, go: b.data.receipt ? () => void openFileOnPhone(ctx, b.data.receipt!.uri, b.data.receipt!.mime ?? 'image/jpeg').then((ok) => (ok ? undefined : toast.show({ message: 'That photo isn’t on this phone any more', icon: 'x' }))) : undefined }] : []),
            { k: 'booking', icon: 'pin', color: C.mid, title: 'Booking', sub: d.event ? `${d.event.title} · a part payment` : 'none · not a part payment', pill: null, go: d.event ? () => router.push(tripRoutes.booking(d.event!.id)) : undefined },
          ].map((r, i) => (
            <React.Fragment key={r.k}>
              {i ? <View style={{ height: 1, backgroundColor: C.line }} /> : null}
              <Pressable disabled={!r.go} accessibilityRole={r.go ? 'button' : undefined} onPress={r.go} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 48 }}>
                <View style={{ justifyContent: 'center', alignItems: 'center', width: 36, height: 36, backgroundColor: C.raised, borderRadius: 18 }}>
                  <LinkIcon k={r.icon} color={r.color} />
                </View>
                <View style={{ flexGrow: 1, flexShrink: 1, gap: 1, minWidth: 0 }}>
                  <Text style={{ color: C.white, fontSize: 16, lineHeight: 21, fontFamily: F.s }}>{r.title}</Text>
                  <Text numberOfLines={2} style={{ color: C.mid, fontSize: 13, lineHeight: 17, fontFamily: F.m }}>{r.sub}</Text>
                </View>
                {r.pill ? <LimePill h={26}>{r.pill}</LimePill> : null}
              </Pressable>
              {r.k === 'txn' && picking ? (
                <View style={{ gap: 2, paddingLeft: 50, paddingBottom: 6 }}>
                  <Text style={{ color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: F.r }}>{charges.length ? 'Card payments near that day and amount. Pick the one that paid this.' : 'No card payment near that day and amount.'}</Text>
                  {charges.slice(0, 6).map((t) => (
                    <View key={t.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, borderTopWidth: 1, borderTopColor: C.line }}>
                      <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, fontFamily: F.s }}>{t.title}</Text>
                        <Text numberOfLines={1} style={{ color: C.mid, fontSize: 12, fontVariant: ['tabular-nums'], fontFamily: F.m }}>{`${dayMonth(t.data.date)} · ${money(t.data.amount, 'INR')}`}</Text>
                      </View>
                      <Pressable accessibilityRole="button" accessibilityLabel={`${t.title} paid this`} onPress={() => pick(t.id, t.title)} style={({ pressed }) => ({ justifyContent: 'center', height: 32, paddingHorizontal: 12, backgroundColor: C.lime, borderRadius: 16, opacity: pressed ? 0.8 : 1 })}>
                        <Text style={{ color: C.ink, fontSize: 13, fontFamily: F.s }}>This one</Text>
                      </Pressable>
                    </View>
                  ))}
                </View>
              ) : null}
            </React.Fragment>
          ))}
        </View>
      </Anim>

      <Anim k="jr" delay={470} style={{ flexDirection: 'row', gap: 8 }}>
        <Pressable accessibilityRole="button" onPress={del} style={({ pressed }) => ({ justifyContent: 'center', alignItems: 'center', flexGrow: 1, flexShrink: 1, flexBasis: 0, height: 46, borderWidth: 1.5, borderColor: 'rgba(245,245,247,0.28)', borderRadius: 999, opacity: pressed ? 0.8 : 1 })}>
          <Text style={{ color: C.white, fontSize: 15, fontFamily: F.s }}>Delete</Text>
        </Pressable>
        {!payment && trip ? (
          <Pressable accessibilityRole="button" onPress={edit} style={({ pressed }) => ({ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', flexGrow: 1, flexShrink: 1, flexBasis: 0, gap: 8, height: 46, backgroundColor: C.lime, borderRadius: 999, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
            <Ic n="pencil" size={16} color={C.ink} />
            <Text style={{ color: C.ink, fontSize: 15, fontFamily: F.s }}>Edit</Text>
          </Pressable>
        ) : null}
      </Anim>

      {trip && !payment ? (
        <Anim k="jr" delay={530} style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ic n="spark" size={14} color={C.lime} />
            <Text style={{ color: C.mid, fontSize: 10, letterSpacing: 1.5, fontFamily: MONO }}>ASK THE COPILOT</Text>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {[method === 'equal' ? 'Split it by what each had instead' : 'Split it equally instead', `Who still owes from ${b.data.date === today() ? 'today' : dayMonth(b.data.date)}?`, ...(people.length > 1 ? [`Move a line to ${n(people.find((p) => p !== payer) ?? people[0]!)}`] : [])].map((q) => (
              <Pressable key={q} accessibilityRole="button" onPress={() => router.push(tripRoutes.copilot(trip.id, `${q} (${b.title}, ${money(b.data.amount, cur)}, ${dayMonth(b.data.date)})`))} style={({ pressed }) => ({ justifyContent: 'center', height: 36, paddingHorizontal: 14, borderWidth: 1, borderColor: 'rgba(215,245,92,0.35)', borderRadius: 999, opacity: pressed ? 0.75 : 1 })}>
                <Text style={{ color: C.white, fontSize: 13, fontFamily: F.s }}>{q}</Text>
              </Pressable>
            ))}
          </View>
        </Anim>
      ) : null}
    </>
  );
  if (!trip) {
    return <View style={{ flex: 1, backgroundColor: C.ink, padding: 20, gap: 12 }}>{body}</View>;
  }
  return (
    <TripScreen tripId={trip.id} active="money">
      {body}
    </TripScreen>
  );
}

/** The three link rows' icons: a bank, a receipt, a pin. */
function LinkIcon({ k, color }: { k: string; color: string }) {
  const d = k === 'bank' ? ['M3 21h18', 'M5 21V10', 'M19 21V10', 'M9 21V10', 'M15 21V10', 'm2 10 10-6 10 6'] : k === 'receipt2' ? ['M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z', 'M9 8h6', 'M9 12h6'] : ['M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z'];
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {d.map((x) => <Path key={x} d={x} />)}
      {k === 'pin' ? <Circle cx={12} cy={10} r={2.5} /> : null}
    </Svg>
  );
}
