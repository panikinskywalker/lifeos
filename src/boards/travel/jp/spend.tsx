import React, { useMemo, useState } from 'react';
import { Image, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { persistAttachment } from '@ui/lib/files';
import Svg, { Path } from 'react-native-svg';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import { owedOf, splitLeft, splitProblem, type Party, type SplitSpec } from '@core/money/split';
import { useLive } from '@ui/hooks';
import { useToast } from '@ui/kit';
import { BILL_CATEGORIES, makeBill, PAID_WITH, startCategory, type BillData, type PaidWith } from '@modules/finance';
import { swQueued } from '@modules/finance/splitwise';
import { FIRST_IC, icCards, icLabel, lastIcCard, rateFor, tripParties, type IcCardInfo, type TripData } from '@modules/travel';
import { Anim } from './kit';
import { C, money, symOf, TripHeader, tripRoutes, goTrip } from './shell';
import { CAT_ICON, dayMonth, F, Face, faceColor, Ic, Label, Seg, today, useNames, useTrip } from '../money';

/**
 * Log a spend, drawn to JP-AddExpense: a sheet over Money with the amount
 * typed on its own keypad (its ₹ value live), the category, who paid, how it
 * splits (equal, shares, exact, just you) with each share as a face, what it
 * was; saved to Settle up as finance's Bill, with Undo. With `bill` it edits
 * that Bill; `amount` starts it at an amount; `split=exact` starts on Exact.
 */

/** The sheet over the trip's Money page that Log a spend and Split a receipt are drawn as. */
export function SheetFrame({ trip, title, onClose, right, children }: { trip: ObjectRecord<TripData>; title: string; onClose: () => void; right?: React.ReactNode; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: C.ink, overflow: 'hidden' }}>
      <View pointerEvents="none" style={{ paddingTop: insets.top + 12, paddingHorizontal: 20, opacity: 0.5 }}>
        <TripHeader trip={trip} label="Money" />
      </View>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.62)' }} />
      <Anim k="jr" style={{ position: 'absolute', top: insets.top + 40, right: 0, bottom: 0, left: 0, backgroundColor: C.tile, borderTopLeftRadius: 32, borderTopRightRadius: 32, boxShadow: '0 -16px 40px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingTop: 10, paddingHorizontal: 20, paddingBottom: 28 + insets.bottom }}>
          <View style={{ alignSelf: 'center', width: 36, height: 5, backgroundColor: 'rgba(245,245,247,0.25)', borderRadius: 3 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ justifyContent: 'center', alignItems: 'center', width: 40, height: 40, backgroundColor: C.raised, borderRadius: 20 }}>
              <Ic n="x" size={16} />
            </Pressable>
            <Text style={{ color: C.white, fontSize: 17, textAlign: 'center', fontFamily: F.b, flexGrow: 1, flexShrink: 1 }}>{title}</Text>
            {right ?? <View style={{ width: 40 }} />}
          </View>
          {children}
        </ScrollView>
      </Anim>
    </View>
  );
}

/** ₹ / local, inside a sheet: which currency the amount is in. */
export function CurSwitch({ local, value, onChange, more = [] }: { local: string; value: string; onChange: (c: string) => void; /** Other currencies the trip has a rate for (USD). */ more?: string[] }) {
  return (
    <View style={{ flexDirection: 'row', padding: 3, backgroundColor: C.raised, borderRadius: 999 }}>
      {[...new Set(['INR', local, ...more])].map((c) => (
        <Pressable key={c} accessibilityRole="button" accessibilityLabel={`In ${c}`} accessibilityState={{ selected: value === c }} onPress={() => onChange(c)} style={{ justifyContent: 'center', alignItems: 'center', width: 30, height: 30, backgroundColor: value === c ? C.white : 'transparent', borderRadius: 15 }}>
          <Text style={{ color: value === c ? C.ink : C.mid, fontSize: 13, fontFamily: F.b }}>{symOf(c).trim()}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** `me`: only who paid (it was theirs) · `own`: each one ticked paid the amount for themselves (an eSIM each). */
type Method = 'equal' | 'shares' | 'exact' | 'percent' | 'adjust' | 'me' | 'own';
/** The ways typed per person on the keypad. */
const TYPED: Method[] = ['exact', 'percent', 'adjust'];
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del'];

/** "3630.5" shown as 3,630.5 (en-IN grouping for ₹). */
const grouped = (s: string, cur: string) => {
  if (!s) return '0';
  const [i, f] = s.split('.');
  const n = Number(i || '0').toLocaleString(cur === 'INR' ? 'en-IN' : 'en-US');
  return f != null ? `${n}.${f}` : n;
};
const typed = (s: string, k: string) => {
  if (k === 'del') return s.slice(0, -1);
  if (k === '.') return s.includes('.') ? s : `${s || '0'}.`;
  if (/\.\d\d$/.test(s) || s.replace('.', '').length >= 9) return s;
  return s === '0' ? k : s + k;
};

export function SpendScreen({ ctx, params }: { ctx: LifeOSContext; params: Record<string, string> }) {
  const router = useRouter();
  const edit = useLive((os) => {
    const b = params.bill ? os.records.get<BillData>(params.bill) : null;
    return b?.object === 'bill' ? b : null;
  }, [params.bill]);
  const trip = useTrip(params.trip ?? edit?.data.tripId);
  const close = () => (router.canGoBack() ? router.back() : trip ? goTrip(router, tripRoutes.money(trip.id, 'settle')) : router.replace(tripRoutes.travel));
  if (!trip) {
    return (
      <View style={{ flex: 1, backgroundColor: C.ink, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: C.mid, fontSize: 15, fontFamily: F.s }}>That trip isn’t here any more.</Text>
      </View>
    );
  }
  return <SpendForm key={edit?.id ?? 'new'} ctx={ctx} trip={trip} edit={edit} params={params} close={close} />;
}

/** Paid by: several people, each their part. */
const SEVERAL = '+several';

function SpendForm({ ctx, trip, edit, params, close }: { ctx: LifeOSContext; trip: ObjectRecord<TripData>; edit: ObjectRecord<BillData> | null; params: Record<string, string>; close: () => void }) {
  const toast = useToast();
  const names = useNames(trip);
  const parties = tripParties(trip);
  const local = trip.data.localCurrency ?? 'INR';
  const startMethod = (): Method => {
    if (!edit) return params.split === 'exact' ? 'exact' : 'equal';
    const s = edit.data.split;
    const live = Object.entries(s.shares).filter(([, v]) => Number(v) > 0).map(([p]) => p);
    const payers = Object.keys(s.payers);
    if (payers.length > 1 && s.method === 'exact' && payers.every((p) => Math.abs((s.payers[p] ?? 0) - Number(s.shares[p] ?? 0)) < 0.01) && live.length === payers.length) return 'own';
    if (s.method === 'equal') return live.length === 1 && live[0] === payers[0] ? 'me' : 'equal';
    if (s.method === 'shares') return 'shares';
    if (s.method === 'percent' || s.method === 'adjust') return s.method;
    return 'exact';
  };
  const editOwed = edit ? owedOf(edit.data.amount, edit.data.split) : {};
  const editOwn = edit ? startMethod() === 'own' : false;
  const editSeveral = !!edit && !editOwn && Object.keys(edit.data.split.payers).length > 1;
  const [amt, setAmt] = useState(edit ? String(editOwn ? Object.values(edit.data.split.payers)[0] : edit.data.amount) : params.amount && Number(params.amount) > 0 ? String(Number(params.amount)) : '');
  const [cur, setCur] = useState(edit?.data.currency ?? local);
  const [picked, setCat] = useState<string | null>(edit ? edit.data.category ?? 'other' : null);
  // Several paid (19 Dec): one bill, paid by more than one person, each their part, typed on the keypad.
  const [payer, setPayer] = useState<Party>(editSeveral ? SEVERAL : edit ? Object.keys(edit.data.split.payers)[0] ?? 'me' : 'me');
  const [paid, setPaid] = useState<Record<Party, string>>(() => (editSeveral ? Object.fromEntries(Object.entries(edit!.data.split.payers).map(([p, v]) => [p, String(v)])) : {}));
  const [method, setMethod] = useState<Method>(startMethod);
  const [inc, setInc] = useState<Record<Party, boolean>>(() => Object.fromEntries(parties.map((p) => [p, edit ? Number(edit.data.split.shares[p] ?? 0) > 0 : true])));
  const [counts, setCounts] = useState<Record<Party, number>>(() => Object.fromEntries(parties.map((p) => [p, edit?.data.split.method === 'shares' ? Number(edit.data.split.shares[p] ?? 0) : 1])));
  const [exact, setExact] = useState<Record<Party, string>>(() => Object.fromEntries(parties.map((p) => [p, !edit ? '' : edit.data.split.method === 'percent' || edit.data.split.method === 'adjust' ? (Number(edit.data.split.shares[p]) ? String(edit.data.split.shares[p]) : '') : editOwed[p] ? String(editOwed[p]) : ''])));
  // Splitwise's other fields (20 Dec): the day, a note, a photo of the bill.
  const [date, setDate] = useState(edit?.data.date ?? today());
  const [note, setNote] = useState(edit?.data.notes ?? '');
  const [photo, setPhoto] = useState<{ uri: string; mime?: string; kept?: boolean } | null>(edit?.data.receipt ? { uri: edit.data.receipt.uri, mime: edit.data.receipt.mime, kept: true } : null);
  /** The total, a person's exact share, or (`$` + who) what they paid. */
  const [focus, setFocus] = useState<'total' | Party>('total');
  const several = payer === SEVERAL;
  const [what, setWhat] = useState(edit?.title ?? '');
  const cat = picked ?? startCategory(what);
  const [paidWith, setPaidWith] = useState<PaidWith | undefined>(edit?.data.paidWith);
  // Your own IC cards, when you are the one (or one of those) paying; it starts on the one you used last.
  const cards = useLive((os) => icCards(os, trip.id), [trip.id]);
  const lastIc = useLive((os) => lastIcCard(os, trip), [trip.id]);
  const [icPick, setIcPick] = useState<string | undefined>(edit?.data.paidWith === 'ic' ? edit.data.icCard ?? FIRST_IC : undefined);
  const ic = icPick ?? lastIc;
  const myIc = payer === 'me' || several || method === 'own';
  const [error, setError] = useState<string | null>(null);
  // Each their own: the amount is each person's; the Bill is all of them together.
  const ownIn = parties.filter((p) => inc[p]);
  const per = Number(amt) || 0;
  const n = method === 'own' ? per * ownIn.length : per;
  const rate = rateFor(trip, cur);
  const spec: SplitSpec = useMemo(() => {
    if (method === 'own') {
      const each = Object.fromEntries(ownIn.map((p) => [p, per]));
      return { payers: each, method: 'exact', shares: each };
    }
    const payers = several ? Object.fromEntries(parties.filter((p) => Number(paid[p]) > 0).map((p) => [p, Number(paid[p])])) : { [payer]: n };
    if (method === 'me') return { payers, method: 'equal', shares: { [several ? 'me' : payer]: 1 } };
    if (method === 'shares') return { payers, method: 'shares', shares: Object.fromEntries(parties.map((p) => [p, counts[p] ?? 0])) };
    if (method === 'exact' || method === 'percent' || method === 'adjust') return { payers, method, shares: Object.fromEntries(parties.map((p) => [p, Number(exact[p]) || 0])) };
    return { payers, method: 'equal', shares: Object.fromEntries(parties.map((p) => [p, inc[p] ? 1 : 0])) };
  }, [payer, paid, n, per, method, parties, counts, exact, inc]); // eslint-disable-line react-hooks/exhaustive-deps
  const owed = n ? owedOf(n, spec) : {};
  const left = method === 'own' ? null : splitLeft(n, spec, (v) => money(v, cur));
  const paidSum = parties.reduce((a, p) => a + (Number(paid[p]) || 0), 0);
  const press = (k: string) => {
    setError(null);
    if (focus.startsWith('$')) setPaid((x) => ({ ...x, [focus.slice(1)]: typed(x[focus.slice(1)] ?? '', k) }));
    else if (focus === 'total' || !TYPED.includes(method)) setAmt((s) => typed(s, k));
    else setExact((x) => ({ ...x, [focus]: typed(x[focus] ?? '', k) }));
  };
  const inrOf = (v: number) => (cur === 'INR' ? v : rate ? v * rate : null);
  const tot = inrOf(n);
  const people = Object.values(owed).filter((v) => v > 0.005).length;
  const liveLine = !n
    ? cur !== 'INR' && rate ? `${symOf(cur).trim()}1 = ₹${rate.toFixed(4)}` : 'Type the amount'
    : [cur !== 'INR' ? (tot != null ? `≈ ${money(tot)}` : 'no rate for this currency yet') : null, method === 'own' ? `${ownIn.length} × ${money(per, cur)} · each paid their own, nobody owes` : null, method !== 'own' && tot != null && people > 1 && method === 'equal' ? `${money(tot / people)} each` : tot != null && owed.me ? `your share ${money(inrOf(owed.me)!)}` : null].filter(Boolean).join(' · ');
  const tap = (p: Party) => {
    setError(null);
    if (method === 'equal' || method === 'own') setInc((x) => ({ ...x, [p]: !x[p] }));
    else if (method === 'shares') setCounts((x) => ({ ...x, [p]: ((x[p] ?? 0) + 1) % 6 }));
    else if (TYPED.includes(method)) setFocus(focus === p ? 'total' : p);
  };
  // The trip's days to pick from (and the spend's own, when it was outside them).
  const days = useMemo(() => {
    const out: string[] = [];
    const a = trip.data.startDate, b = trip.data.endDate;
    if (a && b) for (let d = new Date(`${a}T12:00:00Z`); d.toISOString().slice(0, 10) <= b && out.length < 120; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
    for (const x of [today(), date]) if (!out.includes(x)) out.push(x);
    return out.sort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip.data.startDate, trip.data.endDate]);
  const pickPhoto = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6, exif: false });
    const a = r.canceled ? null : r.assets[0];
    if (a) setPhoto({ uri: a.uri, mime: a.mimeType ?? 'image/jpeg' });
  };
  const save = async () => {
    const title = what.trim() || BILL_CATEGORIES.find((c) => c.value === cat)?.label || 'Spend';
    if (!(n > 0)) return setError(method === 'own' ? 'Type the amount each paid, and tick who.' : 'Type the amount.');
    const problem = splitProblem(n, spec);
    if (problem) return setError(problem);
    // A new photo is kept in the app's own folder (the picker's copy is in a cache Android may clear).
    const uri = photo && !photo.kept ? await persistAttachment(photo.uri, `bill-${title}.${photo.mime === 'image/png' ? 'png' : 'jpg'}`) : photo?.uri;
    const receipt = photo && uri ? { uri, name: title, mime: photo.mime } : undefined;
    const input = { amount: n, currency: cur, rate: rate ?? undefined, date, category: cat, split: spec, tripId: trip.id, groupId: trip.data.groupId, paidWith, icCard: paidWith === 'ic' && myIc ? ic : undefined, notes: note.trim() || undefined, receipt };
    if (edit) {
      const prev = { title: edit.title, data: edit.data };
      ctx.records.update<BillData>(edit.id, { title, data: { ...input, inr: rate ? Math.round(n * rate * 100) / 100 : undefined } }, 'user');
      toast.show({ message: `Saved${swQueued(ctx, edit.id)}`, icon: 'check', undo: () => void ctx.records.update<BillData>(edit.id, prev, 'user') });
    } else {
      const b = makeBill(ctx, title, input);
      toast.show({ message: `${title} saved to Settle up${swQueued(ctx, b.id)}`, icon: 'check', undo: () => ctx.records.delete(b.id, 'user') });
    }
    close();
  };
  const cats = BILL_CATEGORIES.filter((c) => c.value !== 'flights' || cat === 'flights');
  const tiles = method === 'me' ? [several ? 'me' : payer] : parties;
  return (
    <SheetFrame trip={trip} title={edit ? 'Edit the spend' : 'Log a spend'} onClose={close} right={local !== 'INR' ? <CurSwitch local={local} value={cur} onChange={setCur} more={Object.keys(trip.data.rates ?? {})} /> : undefined}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Amount ${money(n, cur)}`} onPress={() => setFocus('total')} style={{ alignItems: 'center', gap: 2, paddingVertical: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
          <Text style={{ color: C.mid, fontSize: 24, fontFamily: F.b }}>{symOf(cur).trim()}</Text>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ flexShrink: 1, color: amt ? C.white : 'rgba(245,245,247,0.3)', fontSize: 52, lineHeight: 56, letterSpacing: -2, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{grouped(amt, cur)}</Text>
          {focus === 'total' ? <Anim k="jblink" style={{ width: 2, height: 40, backgroundColor: C.lime }} /> : null}
        </View>
        <Text style={{ color: C.mid, fontSize: 13, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{liveLine}</Text>
      </Pressable>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20 }} contentContainerStyle={{ flexDirection: 'row', gap: 6, paddingHorizontal: 20 }}>
        {cats.map((c) => {
          const on = c.value === cat;
          const icon = c.value === 'other' ? null : CAT_ICON[c.value];
          return (
            <Pressable key={c.value} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => setCat(c.value)} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 36, paddingHorizontal: 16, backgroundColor: on ? C.white : C.raised, borderRadius: 999 }}>
              {icon ? <Ic n={icon} size={15} color={on ? C.ink : C.white} /> : null}
              <Text style={{ color: on ? C.ink : C.white, fontSize: 14, lineHeight: 18, fontFamily: F.s }}>{c.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={{ gap: 6 }}>
        <Label>PAID BY</Label>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {parties.map((p) => {
            const on = p === payer && method !== 'own';
            return (
              <Pressable key={p} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`Paid by ${names[p]}`} onPress={() => { setPayer(p); setFocus('total'); if (method === 'own') setMethod('equal'); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingLeft: 4, paddingRight: 12, backgroundColor: on ? C.white : C.raised, borderRadius: 18 }}>
                <Face name={names[p] ?? '?'} color={faceColor(parties, p)} size={28} font={10} />
                <Text style={{ color: on ? C.ink : C.white, fontSize: 13, fontFamily: F.s }}>{names[p] ?? 'Someone'}</Text>
              </Pressable>
            );
          })}
          {parties.length > 1 ? (
            <Pressable accessibilityRole="button" accessibilityState={{ selected: several && method !== 'own' }} accessibilityLabel="Several people paid" onPress={() => { if (method === 'own') setMethod('equal'); setPayer(SEVERAL); setFocus(n ? `$${parties[0]}` : 'total'); setError(null); }} style={{ justifyContent: 'center', height: 36, paddingHorizontal: 14, backgroundColor: several && method !== 'own' ? C.white : C.raised, borderRadius: 18 }}>
              <Text style={{ color: several && method !== 'own' ? C.ink : C.white, fontSize: 13, fontFamily: F.s }}>Several</Text>
            </Pressable>
          ) : null}
          {parties.length > 1 ? (
            <Pressable accessibilityRole="button" accessibilityState={{ selected: method === 'own' }} accessibilityLabel="Each paid their own, the same amount" onPress={() => { setMethod('own'); setPayer('me'); setFocus('total'); setError(null); }} style={{ justifyContent: 'center', height: 36, paddingHorizontal: 14, backgroundColor: method === 'own' ? C.white : C.raised, borderRadius: 18 }}>
              <Text style={{ color: method === 'own' ? C.ink : C.white, fontSize: 13, fontFamily: F.s }}>Each their own</Text>
            </Pressable>
          ) : null}
        </View>
        {several && method !== 'own' ? (
          <View style={{ gap: 6, padding: 10, backgroundColor: C.tile, borderRadius: 18 }}>
            <Label>WHAT EACH PAID</Label>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {parties.map((p) => {
                const on = focus === `$${p}`;
                return (
                  <Pressable key={p} accessibilityRole="button" accessibilityLabel={`${names[p]} paid ${paid[p] || 'nothing'}; tap to type it`} onPress={() => setFocus(`$${p}`)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 8, backgroundColor: C.raised, borderRadius: 14, borderWidth: 1.5, borderColor: on ? C.lime : 'transparent', flexGrow: 1, flexShrink: 1, flexBasis: parties.length > 3 ? '30%' : 0, minWidth: 0 }}>
                    <Face name={names[p] ?? '?'} color={faceColor(parties, p)} size={24} font={9} />
                    <View style={{ minWidth: 0, flexShrink: 1 }}>
                      <Text numberOfLines={1} style={{ color: C.mid, fontSize: 11, fontFamily: F.s }}>{names[p] ?? 'Someone'}</Text>
                      <Text numberOfLines={1} style={{ color: C.white, fontSize: 13, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{paid[p] ? `${symOf(cur).trim()}${grouped(paid[p]!, cur)}` : '–'}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
            <Text style={{ color: Math.abs(paidSum - n) < 0.01 && n ? C.lime : C.mid, fontSize: 12, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{!n ? 'Type the total first, then tap each person for what they paid' : Math.abs(paidSum - n) < 0.01 ? `Adds up to ${money(n, cur)}` : paidSum < n ? `${money(n - paidSum, cur)} still to place` : `${money(paidSum - n, cur)} over the total`}</Text>
          </View>
        ) : null}
        {method === 'own' ? <Text style={{ color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: F.s }}>Type what each paid for themselves; tap anyone not in it. Nobody owes anyone.</Text> : null}
      </View>

      <View style={{ gap: 6 }}>
        <Label>PAID WITH</Label>
        <PaidWithRow value={paidWith} card={ic} cards={myIc ? cards : []} onPick={(w, c) => { setPaidWith(w); if (c) setIcPick(c); }} />
      </View>

      {parties.length > 1 ? (
        method === 'own' ? null : <Seg options={[{ value: 'equal', label: 'Equal' }, { value: 'shares', label: 'Shares' }, { value: 'exact', label: 'Exact' }, { value: 'percent', label: '%' }, { value: 'adjust', label: '±' }, { value: 'me', label: payer === 'me' || several ? 'Just me' : `Just ${(names[payer] ?? 'them').split(' ')[0]}` }]} value={method} onChange={(m) => { if (TYPED.includes(m) && m !== method) setExact(Object.fromEntries(parties.map((p) => [p, '']))); setMethod(m); setFocus('total'); setError(null); }} bg={C.raised} />
      ) : null}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {tiles.map((p) => {
          const off = method === 'equal' || method === 'own' ? !inc[p] : method === 'shares' ? !counts[p] : false;
          const focused = TYPED.includes(method) && focus === p;
          const v = method === 'own' ? (inc[p] ? `paid ${money(per, cur)}` : 'not in it') : method === 'percent' ? `${exact[p] || 0}% · ${money(owed[p] ?? 0, cur)}` : method === 'adjust' ? `${Number(exact[p]) ? `${Number(exact[p]) > 0 ? '+' : '−'}${money(Math.abs(Number(exact[p])), cur)} · ` : ''}${money(owed[p] ?? 0, cur)}` : method === 'exact' ? (exact[p] ? `${symOf(cur).trim()}${grouped(exact[p]!, cur)}` : '–') : money(owed[p] ?? 0, cur);
          return (
            <Pressable key={p} accessibilityRole="button" accessibilityState={{ selected: !off }} accessibilityLabel={`${names[p]} ${v}`} disabled={method === 'me'} onPress={() => tap(p)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 10, backgroundColor: C.raised, borderRadius: 16, borderWidth: 1.5, borderColor: focused ? C.lime : 'transparent', flexGrow: 1, flexShrink: 1, flexBasis: tiles.length > 3 ? '30%' : 0, minWidth: 0, opacity: off ? 0.45 : 1 }}>
              <Face name={names[p] ?? '?'} color={faceColor(parties, p)} size={26} font={9} />
              <View style={{ minWidth: 0, flexShrink: 1 }}>
                <Text numberOfLines={1} style={{ color: C.white, fontSize: 12, fontFamily: F.s }}>{names[p] ?? 'Someone'}{method === 'shares' ? ` ×${counts[p] ?? 0}` : ''}</Text>
                <Text numberOfLines={1} style={{ color: C.white, fontSize: 13, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{v}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>

      {left ? <Text accessibilityLiveRegion="polite" style={{ color: left.done ? C.lime : C.white, fontSize: 14, lineHeight: 18, textAlign: 'center', fontVariant: ['tabular-nums'], fontFamily: F.s }}>{left.text}</Text> : null}

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 46, paddingHorizontal: 18, backgroundColor: C.tile, borderWidth: 1, borderColor: C.line, borderRadius: 999 }}>
        <Ic n="file" size={18} color="rgba(245,245,247,0.55)" />
        <TextInput value={what} onChangeText={setWhat} placeholder="What was it?" placeholderTextColor="rgba(245,245,247,0.55)" accessibilityLabel="What was it" style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, color: C.white, fontSize: 16, fontFamily: F.m, padding: 0 }} />
      </View>

      {method === 'adjust' ? (
        <Text style={{ color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: F.s }}>
          {'Equal parts, then plus or minus for anyone. Tap a person, type, '}
          <Text onPress={() => focus !== 'total' && setExact((x) => ({ ...x, [focus]: (x[focus] ?? '').startsWith('-') ? x[focus]!.slice(1) : `-${x[focus] ?? ''}` }))} style={{ color: C.lime }}>make it a minus</Text>
        </Text>
      ) : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20 }} contentContainerStyle={{ flexDirection: 'row', gap: 6, paddingHorizontal: 20 }}>
        {days.map((x) => {
          const on = x === date;
          return (
            <Pressable key={x} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`On ${dayMonth(x)}`} onPress={() => setDate(x)} style={{ justifyContent: 'center', height: 32, paddingHorizontal: 12, backgroundColor: on ? C.white : C.raised, borderRadius: 16 }}>
              <Text style={{ color: on ? C.ink : C.white, fontSize: 12, fontFamily: F.s }}>{x === today() ? 'Today' : dayMonth(x)}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <TextInput value={note} onChangeText={setNote} placeholder="Add a note" placeholderTextColor="rgba(245,245,247,0.55)" accessibilityLabel="Note" style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, height: 40, paddingHorizontal: 16, color: C.white, fontSize: 14, fontFamily: F.m, backgroundColor: C.tile, borderWidth: 1, borderColor: C.line, borderRadius: 20 }} />
        <Pressable accessibilityRole="button" accessibilityLabel={photo ? 'Remove the photo' : 'Add a photo of the bill'} onPress={() => (photo ? setPhoto(null) : void pickPhoto())} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingLeft: photo ? 4 : 14, paddingRight: 14, backgroundColor: C.raised, borderRadius: 20 }}>
          {photo ? <Image source={{ uri: photo.uri }} style={{ width: 32, height: 32, borderRadius: 16 }} /> : <Ic n="plus" size={14} />}
          <Text style={{ color: C.white, fontSize: 13, fontFamily: F.s }}>{photo ? 'Remove' : 'Photo'}</Text>
        </Pressable>
      </View>

      <View style={{ gap: 6 }}>
        {[0, 1, 2, 3].map((r) => (
          <View key={r} style={{ flexDirection: 'row', gap: 6 }}>
            {KEYS.slice(r * 3, r * 3 + 3).map((k) => (
              <Pressable key={k} accessibilityRole="button" accessibilityLabel={k === 'del' ? 'Delete a digit' : k === '.' ? 'Point' : k} onPress={() => press(k)} onLongPress={k === 'del' ? () => (focus.startsWith('$') ? setPaid((x) => ({ ...x, [focus.slice(1)]: '' })) : focus === 'total' || !TYPED.includes(method) ? setAmt('') : setExact((x) => ({ ...x, [focus]: '' }))) : undefined} style={({ pressed }) => ({ justifyContent: 'center', alignItems: 'center', height: 44, backgroundColor: k === 'del' ? (pressed ? C.raised : 'transparent') : pressed ? '#33333A' : C.raised, borderRadius: 14, flexGrow: 1, flexShrink: 1, flexBasis: 0 })}>
                {k === 'del' ? (
                  <Svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke={C.white} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                    <Path d="M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z" />
                    <Path d="m12 9 6 6" />
                    <Path d="m18 9-6 6" />
                  </Svg>
                ) : (
                  <Text style={{ color: C.white, fontSize: 20, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{k}</Text>
                )}
              </Pressable>
            ))}
          </View>
        ))}
      </View>

      {error ? <Text style={{ color: C.coral, fontSize: 13, textAlign: 'center', fontFamily: F.s }}>{error}</Text> : null}
      <Pressable accessibilityRole="button" onPress={save} style={({ pressed }) => ({ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, height: 52, backgroundColor: C.lime, borderRadius: 999, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
        <Ic n="check" size={17} color={C.ink} />
        <Text style={{ color: C.ink, fontSize: 16, lineHeight: 20, fontFamily: F.s }}>{edit ? 'Save' : 'Save to Settle up'}</Text>
      </Pressable>
    </SheetFrame>
  );
}

/**
 * How it was paid, one tap: Cash, each of your IC cards by name, Card, Forex
 * card. With no cards given (someone else paid) there is one plain IC card.
 */
export function PaidWithRow({ value, card, cards, onPick }: { value?: PaidWith; card?: string | null; cards: IcCardInfo[]; onPick: (v: PaidWith | undefined, card?: string) => void }) {
  const chips = PAID_WITH.flatMap((o) => (o.value === 'ic' && cards.length ? cards.map((c) => ({ value: o.value, id: c.id, label: icLabel(c) })) : [{ value: o.value, id: undefined as string | undefined, label: o.label }]));
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
      {chips.map((o) => {
        const on = o.value === value && (!o.id || o.id === card);
        return (
          <Pressable key={o.id ?? o.value} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`Paid with ${o.label}`} onPress={() => onPick(on ? undefined : o.value, o.id)} style={{ justifyContent: 'center', height: 36, paddingHorizontal: 14, backgroundColor: on ? C.white : C.raised, borderRadius: 18 }}>
            <Text style={{ color: on ? C.ink : C.white, fontSize: 13, fontFamily: F.s }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
