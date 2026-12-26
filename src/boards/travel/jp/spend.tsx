import React, { useMemo, useState } from 'react';
import { Image, KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { persistAttachment } from '@ui/lib/files';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import { owedOf, splitLeft, splitProblem, type Party, type SplitSpec } from '@core/money/split';
import { useLive } from '@ui/hooks';
import { useToast } from '@ui/kit';
import { makeBill, PAID_WITH, startCategory, type BillData, type PaidWith } from '@modules/finance';
import { swQueued } from '@modules/finance/splitwise';
import { FIRST_IC, icCards, icLabel, lastIcCard, rateFor, tripParties, type IcCardInfo, type TripData } from '@modules/travel';
import { Anim } from './kit';
import { C, money, symOf, TripHeader, tripRoutes, goTrip } from './shell';
import { catName, CategoryChips, Chip, Chips, DayChips, FormError, FormRow, HINT, num, NumBox, PayerChips, PersonLine, SaveButton } from './form';
import { dayMonth, F, faceColor, Ic, today, useNames, useTrip } from '../money';

/**
 * Log a spend: a plain form (27 Dec, Rutvij: "simplify the UI and UX and make
 * it like normalish"). The amount and what it was, then a line each for the
 * category, who paid, the split, the day, how it was paid and a note, already
 * filled in and opened by a tap. Saved to Settle up as finance's Bill, with
 * Undo. With `bill` it edits that Bill; `amount` starts it at an amount;
 * `split=exact` starts on each person's amount.
 */

/** The sheet over the trip's Money page that Log a spend and Split a receipt are drawn as. */
export function SheetFrame({ trip, title, onClose, right, foot, children }: { trip: ObjectRecord<TripData>; title: string; onClose: () => void; right?: React.ReactNode; /** Stays at the bottom, above the keyboard (Save). */ foot?: React.ReactNode; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: C.ink, overflow: 'hidden' }}>
      <View pointerEvents="none" style={{ paddingTop: insets.top + 12, paddingHorizontal: 20, opacity: 0.5 }}>
        <TripHeader trip={trip} label="Money" />
      </View>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.62)' }} />
      <Anim k="jr" style={{ position: 'absolute', top: insets.top + 40, right: 0, bottom: 0, left: 0, backgroundColor: C.tile, borderTopLeftRadius: 32, borderTopRightRadius: 32, boxShadow: '0 -16px 40px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
        <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={insets.top + 40} style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingTop: 10, paddingHorizontal: 20, paddingBottom: foot ? 20 : 28 + insets.bottom }}>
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
        {foot ? <View style={{ gap: 10, paddingTop: 12, paddingHorizontal: 20, paddingBottom: 14 + insets.bottom, borderTopWidth: 1, borderTopColor: C.line }}>{foot}</View> : null}
        </KeyboardAvoidingView>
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
/** The ways typed per person. */
const TYPED: Method[] = ['exact', 'percent', 'adjust'];
const METHODS: Array<[Method, string]> = [['equal', 'Equally'], ['exact', 'By amount'], ['shares', 'By shares'], ['percent', 'By percent'], ['adjust', 'Equal, plus or minus']];
type Row = 'cat' | 'payer' | 'split' | 'day' | 'with' | 'note';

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
  // Several paid (19 Dec): one bill, paid by more than one person, each their part.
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
  const [open, setOpen] = useState<Row | null>(params.split === 'exact' && !edit ? 'split' : null);
  const toggle = (r: Row) => setOpen((x) => (x === r ? null : r));
  const router = useRouter();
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
  const inrOf = (v: number) => (cur === 'INR' ? v : rate ? v * rate : null);
  const tot = inrOf(n);
  const people = Object.values(owed).filter((v) => v > 0.005).length;
  const liveLine = !n
    ? cur !== 'INR' && rate ? `${symOf(cur).trim()}1 = ₹${rate.toFixed(4)}` : ''
    : [cur !== 'INR' ? (tot != null ? `≈ ${money(tot)}` : 'no rate for this currency yet') : null, method === 'own' ? `${ownIn.length} × ${money(per, cur)} · each paid their own, nobody owes` : null, method !== 'own' && tot != null && people > 1 && method === 'equal' ? `${money(tot / people)} each` : tot != null && owed.me ? `your share ${money(inrOf(owed.me)!)}` : null].filter(Boolean).join(' · ');
  const setHow = (m: Method) => {
    if (TYPED.includes(m) && m !== method) setExact({});
    if (m === 'own') setPayer('me');
    setMethod(m);
    setError(null);
  };
  const name = (p: Party) => names[p] ?? 'Someone';
  const inCount = ownIn.length;
  const splitWords = method === 'own' ? 'Each paid their own' : method === 'me' ? `Just ${name(several ? 'me' : payer)}` : method === 'equal' ? (inCount === parties.length ? 'Equally' : `Equally, ${inCount} of ${parties.length}`) : METHODS.find(([m]) => m === method)![1];
  const icName = cards.find((c) => c.id === ic);
  const withWords = !paidWith ? 'Not set' : paidWith === 'ic' && myIc && icName ? icLabel(icName) : PAID_WITH.find((o) => o.value === paidWith)?.label ?? 'Not set';
  const dayWords = (d: string) => (d === today() ? 'Today' : d === yesterday ? 'Yesterday' : dayMonth(d));
  // Today and yesterday first, then the trip's days (and the spend's own, when it was outside them).
  const yesterday = new Date(Date.parse(`${today()}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const days = useMemo(() => {
    const out: string[] = [];
    const a = trip.data.startDate, b = trip.data.endDate;
    if (a && b) for (let d = new Date(`${a}T12:00:00Z`); d.toISOString().slice(0, 10) <= b && out.length < 120; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
    return [...new Set([date, today(), yesterday, ...out])];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip.data.startDate, trip.data.endDate]);
  const pickPhoto = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6, exif: false });
    const a = r.canceled ? null : r.assets[0];
    if (a) setPhoto({ uri: a.uri, mime: a.mimeType ?? 'image/jpeg' });
  };
  const save = async () => {
    const title = what.trim() || catName(cat);
    if (!(n > 0)) return setError(method === 'own' ? 'Type the amount each paid, and tick who.' : 'Type the amount.');
    const problem = splitProblem(n, spec);
    if (problem) {
      setOpen(several && Math.abs(paidSum - n) > 0.009 ? 'payer' : 'split');
      return setError(problem);
    }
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
  return (
    <SheetFrame
      trip={trip}
      title={edit ? 'Edit the spend' : 'Log a spend'}
      onClose={close}
      right={local !== 'INR' ? <CurSwitch local={local} value={cur} onChange={setCur} more={Object.keys(trip.data.rates ?? {})} /> : undefined}
      foot={<><FormError>{error}</FormError><SaveButton onPress={() => void save()} /></>}
    >
      <View style={{ gap: 2, paddingVertical: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ color: C.mid, fontSize: 30, fontFamily: F.b }}>{symOf(cur).trim()}</Text>
          <TextInput autoFocus={!edit && !amt} value={amt} onChangeText={(v) => { setAmt(num(v)); setError(null); }} keyboardType="decimal-pad" placeholder="0" placeholderTextColor="rgba(245,245,247,0.3)" accessibilityLabel={method === 'own' ? 'Amount each paid' : 'Amount'} style={{ flex: 1, minWidth: 0, padding: 0, height: 60, color: C.white, fontSize: 46, letterSpacing: -1.5, fontVariant: ['tabular-nums'], fontFamily: F.b }} />
        </View>
        {liveLine ? <Text style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{liveLine}</Text> : null}
      </View>

      <TextInput value={what} onChangeText={setWhat} placeholder="What was it?" placeholderTextColor={HINT} accessibilityLabel="What was it" style={{ height: 50, paddingHorizontal: 18, color: C.white, fontSize: 16, fontFamily: F.m, backgroundColor: C.raised, borderRadius: 16 }} />

      {edit ? null : (
        <Pressable accessibilityRole="button" onPress={() => router.replace(tripRoutes.receipt(trip.id))} style={({ pressed }) => ({ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, height: 46, borderWidth: 1, borderColor: 'rgba(245,245,247,0.2)', borderRadius: 16, opacity: pressed ? 0.7 : 1 })}>
          <Ic n="receipt" size={17} color={C.lime} />
          <Text style={{ color: C.white, fontSize: 15, fontFamily: F.s }}>Scan a receipt instead</Text>
        </Pressable>
      )}

      <View>
        <FormRow label="Category" value={catName(cat)} open={open === 'cat'} onToggle={() => toggle('cat')}>
          <CategoryChips value={cat} flights={cat === 'flights'} onPick={(c) => { setCat(c); setOpen(null); }} />
        </FormRow>

        {parties.length > 1 ? (
          <>
            <FormRow label="Paid by" value={method === 'own' ? 'Each their own' : several ? 'More than one' : name(payer)} open={open === 'payer'} onToggle={() => toggle('payer')}>
              <Chips>
                <PayerChips parties={parties} names={names} value={method === 'own' || several ? null : payer} onPick={(p) => { setPayer(p); if (method === 'own') setMethod('equal'); setError(null); setOpen(null); }} />
                <Chip label="More than one" a11y="Several people paid" on={several && method !== 'own'} onPress={() => { if (method === 'own') setMethod('equal'); setPayer(SEVERAL); setError(null); }} />
              </Chips>
              {several && method !== 'own' ? (
                <View>
                  {parties.map((p) => (
                    <PersonLine key={p} name={name(p)} color={faceColor(parties, p)}>
                      <NumBox label={`${name(p)} paid`} unit={symOf(cur).trim()} value={paid[p] ?? ''} onChange={(v) => { setPaid((x) => ({ ...x, [p]: v })); setError(null); }} />
                    </PersonLine>
                  ))}
                  <Hint done={!!n && Math.abs(paidSum - n) < 0.01}>{!n ? 'Type the total first, then what each paid' : Math.abs(paidSum - n) < 0.01 ? `Adds up to ${money(n, cur)}` : paidSum < n ? `${money(n - paidSum, cur)} left of ${money(n, cur)}` : `${money(paidSum - n, cur)} over ${money(n, cur)}`}</Hint>
                </View>
              ) : null}
            </FormRow>

            <FormRow label="Split" value={splitWords} open={open === 'split'} onToggle={() => toggle('split')}>
              <Chips>
                {METHODS.map(([m, l]) => <Chip key={m} label={l} on={method === m} onPress={() => setHow(m)} />)}
                <Chip label={`Just ${payer === 'me' || several ? 'me' : name(payer)}`} on={method === 'me'} onPress={() => setHow('me')} />
                <Chip label="Each paid their own" on={method === 'own'} onPress={() => setHow('own')} />
              </Chips>
              {method === 'me' ? null : (
                <View>
                  {parties.map((p) => {
                    const ticks = method === 'equal' || method === 'own';
                    const owes = <Text style={{ color: C.white, fontSize: 15, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{money(owed[p] ?? 0, cur)}</Text>;
                    if (ticks)
                      return (
                        <Pressable key={p} accessibilityRole="checkbox" accessibilityState={{ checked: !!inc[p] }} accessibilityLabel={`${name(p)} is in it`} onPress={() => { setInc((x) => ({ ...x, [p]: !x[p] })); setError(null); }}>
                          <PersonLine name={name(p)} color={faceColor(parties, p)} dim={!inc[p]}>
                            {inc[p] ? owes : null}
                            <View style={{ justifyContent: 'center', alignItems: 'center', width: 24, height: 24, backgroundColor: inc[p] ? C.lime : 'transparent', borderWidth: inc[p] ? 0 : 1.5, borderColor: HINT, borderRadius: 12 }}>{inc[p] ? <Ic n="check" size={14} color={C.ink} /> : null}</View>
                          </PersonLine>
                        </Pressable>
                      );
                    if (method === 'shares')
                      return (
                        <PersonLine key={p} name={name(p)} color={faceColor(parties, p)} dim={!counts[p]}>
                          {owes}
                          {([['−', -1, 'Fewer'], ['+', 1, 'More']] as const).map(([sign, by, word], i) => (
                            <React.Fragment key={sign}>
                              {i ? <Text style={{ minWidth: 16, textAlign: 'center', color: C.white, fontSize: 16, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{counts[p] ?? 0}</Text> : null}
                              <Pressable accessibilityRole="button" accessibilityLabel={`${word} shares for ${name(p)}`} onPress={() => setCounts((x) => ({ ...x, [p]: Math.min(20, Math.max(0, (x[p] ?? 0) + by)) }))} hitSlop={4} style={{ justifyContent: 'center', alignItems: 'center', width: 36, height: 36, backgroundColor: C.raised, borderRadius: 18 }}>
                                <Text style={{ color: C.white, fontSize: 18, lineHeight: 22, fontFamily: F.s }}>{sign}</Text>
                              </Pressable>
                            </React.Fragment>
                          ))}
                        </PersonLine>
                      );
                    return (
                      <PersonLine key={p} name={name(p)} color={faceColor(parties, p)}>
                        {method === 'exact' ? null : owes}
                        <NumBox label={`${name(p)}, ${method === 'percent' ? 'percent' : method === 'adjust' ? 'plus or minus' : 'amount'}`} unit={method === 'percent' ? '%' : method === 'adjust' ? '±' : symOf(cur).trim()} minus={method === 'adjust'} value={exact[p] ?? ''} onChange={(v) => { setExact((x) => ({ ...x, [p]: v })); setError(null); }} />
                      </PersonLine>
                    );
                  })}
                  {left ? <Hint done={left.done}>{left.text}</Hint> : null}
                  {method === 'own' ? <Hint>The amount is what each person paid for themselves. Nobody owes anyone.</Hint> : null}
                </View>
              )}
            </FormRow>
          </>
        ) : null}

        <FormRow label="Date" value={dayWords(date)} open={open === 'day'} onToggle={() => toggle('day')}>
          <DayChips days={days} value={date} label={dayWords} onPick={(d) => { setDate(d); setOpen(null); }} />
        </FormRow>

        <FormRow label="Paid with" value={withWords} open={open === 'with'} onToggle={() => toggle('with')}>
          <PaidWithRow value={paidWith} card={ic} cards={myIc ? cards : []} onPick={(w, c) => { setPaidWith(w); if (c) setIcPick(c); setOpen(null); }} />
        </FormRow>

        <FormRow label="Note and photo" value={[note.trim() || null, photo ? 'Photo added' : null].filter(Boolean).join(' · ') || 'None'} open={open === 'note'} onToggle={() => toggle('note')}>
          <TextInput value={note} onChangeText={setNote} placeholder="Add a note" placeholderTextColor={HINT} accessibilityLabel="Note" style={{ height: 46, paddingHorizontal: 16, color: C.white, fontSize: 15, fontFamily: F.m, backgroundColor: C.raised, borderRadius: 14 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {photo ? <Image source={{ uri: photo.uri }} style={{ width: 40, height: 40, borderRadius: 10 }} /> : null}
            <Chip label={photo ? 'Remove the photo' : 'Add a photo'} on={false} onPress={() => (photo ? setPhoto(null) : void pickPhoto())} />
          </View>
        </FormRow>
      </View>
    </SheetFrame>
  );
}

const Hint = ({ done, children }: { done?: boolean; children: string }) => <Text accessibilityLiveRegion="polite" style={{ paddingTop: 6, color: done ? C.lime : C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{children}</Text>;

/**
 * How it was paid, one tap: Cash, each of your IC cards by name, Card, Forex
 * card. With no cards given (someone else paid) there is one plain IC card.
 */
export function PaidWithRow({ value, card, cards, onPick }: { value?: PaidWith; card?: string | null; cards: IcCardInfo[]; onPick: (v: PaidWith | undefined, card?: string) => void }) {
  const chips = PAID_WITH.flatMap((o) => (o.value === 'ic' && cards.length ? cards.map((c) => ({ value: o.value, id: c.id, label: icLabel(c) })) : [{ value: o.value, id: undefined as string | undefined, label: o.label }]));
  return (
    <Chips>
      {chips.map((o) => {
        const on = o.value === value && (!o.id || o.id === card);
        return <Chip key={o.id ?? o.value} label={o.label} a11y={`Paid with ${o.label}`} on={on} onPress={() => onPick(on ? undefined : o.value, o.id)} />;
      })}
    </Chips>
  );
}
