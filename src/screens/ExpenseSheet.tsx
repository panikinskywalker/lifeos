import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import type { ObjectRecord } from '@core/domain/types';
import { owedOf, splitLeft, splitProblem, type SplitMethod } from '@core/money/split';
import { useLive, useOS } from '@ui/hooks';
import { useTheme } from '@ui/theme/ThemeProvider';
import { blocks } from '@ui/theme/tokens';
import { Button, DateField, Disc, Icon, MoneyField, PickerSheet, Sheet, Text, TextField, useToast } from '@ui/kit';
import { billInr, makeBill, type BillData } from '@modules/finance/bills';
import { balanceWith, recordPayment, undoSettle } from '@modules/finance/split';
import { tripRatesOf } from '@modules/finance/splitwise';

/**
 * Add an expense, Splitwise's way (NR-Money-Split): what and how much, the
 * group, who it's with, who paid, how it's divided (equally, by amount, by
 * percent, by shares, or equal plus adjustments), each person's part and what
 * that leaves owed. Saved as a Bill, so Splitwise gets it with everyone linked.
 * Opened with a Bill, it edits it (and Delete removes it, on Splitwise too).
 */

type Party = string;
const INK = '#0B0B0D';
const METHODS: Array<{ value: SplitMethod; label: string; a11y: string }> = [
  { value: 'equal', label: 'Equal', a11y: 'Equally' },
  { value: 'exact', label: '₹', a11y: 'By amount' },
  { value: 'percent', label: '%', a11y: 'By percent' },
  { value: 'shares', label: '×', a11y: 'By shares' },
  { value: 'adjust', label: '±', a11y: 'Equal, plus or minus each' },
];
const CURRENCIES = ['INR', 'JPY', 'USD', 'EUR', 'GBP', 'AED', 'SGD'];
const today = () => new Date().toISOString().slice(0, 10);
/** Paid by, "each their own". */
const OWN = '*own';

function Caps({ children }: { children: string }) {
  return <Text color="secondary" style={{ fontSize: 14, lineHeight: 18, fontWeight: '600' }}>{children}</Text>;
}

/** A choice pill: white when picked, raised grey otherwise (NR-Money-Split). */
function Choice({ label, on, onPress, a11y }: { label: string; on: boolean; onPress: () => void; a11y?: string }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={a11y ?? label} onPress={onPress} style={({ pressed }) => ({ height: 40, paddingHorizontal: 16, borderRadius: 999, justifyContent: 'center', backgroundColor: on ? t.c.fg.primary : t.c.bg.tileRaised, opacity: pressed ? 0.85 : 1 })}>
      <Text style={{ fontSize: 14, lineHeight: 18, fontWeight: '600', color: on ? INK : t.c.fg.primary }}>{label}</Text>
    </Pressable>
  );
}

export function ExpenseSheet({ visible, onClose, bill, withPerson, groupId: startGroup }: { visible: boolean; onClose: () => void; /** Edit this one. */ bill?: ObjectRecord<BillData> | null; /** Start with them in it. */ withPerson?: string; groupId?: string }) {
  const os = useOS();
  const t = useTheme();
  const toast = useToast();
  const groups = useLive((o) => o.records.query<{ memberIds?: string[] }>('group', {}, { limit: 50 }), []);
  const everyone = useLive((o) => o.records.query('person', {}, { limit: 3000 }).map((p) => ({ id: p.id, title: p.title })), []);
  const name = (p: Party) => (p === 'me' ? 'You' : (os.records.get(p)?.title ?? 'Someone'));
  const first = (p: Party) => name(p).split(' ')[0]!;
  const [what, setWhat] = useState('');
  const [amount, setAmount] = useState<number | undefined>();
  const [currency, setCurrency] = useState('INR');
  const [date, setDate] = useState(today());
  const [groupId, setGroupId] = useState<string | null>(null);
  const [people, setPeople] = useState<Party[]>([]);
  const [payer, setPayer] = useState<Party>('me');
  const [method, setMethod] = useState<SplitMethod>('equal');
  const [values, setValues] = useState<Record<Party, string>>({});
  const [picking, setPicking] = useState(false);
  const [how, setHow] = useState(false);
  const [allCurrencies, setAllCurrencies] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const d = bill?.data;
    // Open on how it is split only when that is out of the ordinary.
    setHow(!!d && (d.split.method !== 'equal' || Object.keys(d.split.payers).join() !== 'me'));
    setAllCurrencies(false);
    setWhat(bill?.title ?? '');
    setAmount(d?.amount);
    setCurrency(d?.currency ?? 'INR');
    setDate(d?.date ?? today());
    setGroupId(d?.groupId ?? startGroup ?? null);
    const inIt = d ? [...new Set([...Object.keys(d.split.payers), ...Object.keys(d.split.shares)])].filter((p) => p !== 'me') : startGroup ? os.groups.members(startGroup).map((m) => m.memberId) : withPerson ? [withPerson] : [];
    setPeople(inIt);
    setPayer(d ? (Object.keys(d.split.payers).length > 1 ? OWN : (Object.keys(d.split.payers)[0] ?? 'me')) : 'me');
    if (d && Object.keys(d.split.payers).length > 1) setAmount(Object.values(d.split.payers)[0]);
    setMethod(d?.split.method ?? 'equal');
    setValues(d && d.split.method !== 'equal' ? Object.fromEntries(Object.entries(d.split.shares).map(([p, v]) => [p, String(v)])) : {});
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const parties: Party[] = ['me', ...people];
  // Each their own (an eSIM each): the amount is each person's, they each paid it for themselves, and nobody owes anyone.
  const own = payer === OWN;
  const each = amount ?? 0;
  const total = own ? each * parties.length : each;
  const shares = own ? Object.fromEntries(parties.map((p) => [p, each])) : method === 'equal' ? Object.fromEntries(parties.map((p) => [p, 1])) : Object.fromEntries(parties.map((p) => [p, Number(values[p] ?? '') || 0]));
  const spec = own ? { payers: Object.fromEntries(parties.map((p) => [p, each])), method: 'exact' as const, shares } : { payers: { [payer]: total }, method, shares };
  // Just you is fine too: your own spend, on a trip or in a group.
  const problem = !what.trim() ? 'Say what it was for.' : !total ? 'Put in the amount.' : splitProblem(total, spec);
  const owed = useMemo(() => (total ? owedOf(total, spec) : {}), [total, method, payer, JSON.stringify(shares)]); // eslint-disable-line react-hooks/exhaustive-deps
  const rate = currency !== 'INR' ? tripRatesOf(os)[currency] : undefined;
  const money = (n: number) => (currency === 'INR' ? os.format.currency(Math.round(n * 100) / 100) : `${currency} ${(Math.round(n * 100) / 100).toLocaleString()}`);
  const left = own ? null : splitLeft(total, spec, money);
  const mine = owed.me ?? 0;
  const net = own ? 0 : payer === 'me' ? total - mine : -mine;

  const howLine = !people.length ? 'Just yours' : own ? 'Each paid their own' : `Paid by ${payer === 'me' ? 'you' : first(payer)} · split ${{ equal: 'equally', exact: 'by amount', percent: 'by percent', shares: 'by shares', adjust: 'equally, with adjustments' }[method]}`;
  const pickGroup = (id: string) => {
    const on = groupId === id ? null : id;
    setGroupId(on);
    if (on) setPeople(os.groups.members(on).map((m) => m.memberId));
  };
  const save = () => {
    if (problem) return;
    // In a trip's group: it is the trip's too, so it counts in what the trip cost.
    const tripId = groupId && os.registry.objects.has('trip') ? os.records.query('trip', { filter: { and: [{ field: 'data.groupId', op: 'eq', value: groupId }] } }, { limit: 1 })[0]?.id : undefined;
    const data = { kind: 'spend' as const, amount: total, currency, date, split: spec, ...(rate ? { rate } : {}), inr: billInr({ amount: total, currency, rate }), groupId: groupId ?? undefined, tripId };
    if (bill) {
      const before = { title: bill.title, data: bill.data };
      os.records.update<BillData>(bill.id, { title: what.trim(), data }, 'user');
      toast.show({ message: 'Expense saved', icon: 'check', undo: () => void os.records.update<BillData>(bill.id, before, 'user') });
    } else {
      const b = makeBill(os, what, { ...data, category: 'other' });
      toast.show({ message: net > 0 ? `Added · ${money(net)} to you` : net < 0 ? `Added · you owe ${money(-net)}` : 'Added', icon: 'check', undo: () => os.records.delete(b.id) });
    }
    onClose();
  };
  const remove = () => {
    if (!bill) return;
    os.records.delete(bill.id);
    toast.show({ message: 'Expense deleted', icon: 'trash', undo: () => os.records.restore(bill.id) });
    onClose();
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={bill ? 'Edit expense' : 'Add an expense'}
      footer={
        <View style={{ gap: 8 }}>
          <Button title={bill ? 'Save' : 'Save expense'} icon="check" block disabled={!!problem} onPress={save} />
          {bill ? <Button title="Delete" icon="trash" variant="secondary" block onPress={remove} /> : null}
        </View>
      }
    >
      <View style={{ gap: 20 }}>
        <View style={{ gap: 10 }}>
          <Caps>With</Caps>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {people.map((p) => (
              <Pressable key={p} accessibilityRole="button" accessibilityLabel={`Remove ${name(p)}`} onPress={() => { setPeople(people.filter((x) => x !== p)); if (payer === p) setPayer('me'); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingLeft: 4, paddingRight: 10, borderRadius: 999, backgroundColor: t.c.bg.tileRaised }}>
                <Disc name={name(p)} colorKey={p} size={32} />
                <Text style={{ fontSize: 14, fontWeight: '600' }}>{first(p)}</Text>
                <Icon name="x" size={14} color={t.c.fg.secondary} />
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" accessibilityLabel="Add person" onPress={() => setPicking(true)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderStyle: 'dashed', borderColor: 'rgba(245,245,247,0.22)' }}>
              <Icon name="plus" size={14} color={blocks.lime} />
              <Text style={{ fontSize: 14, fontWeight: '600' }}>Add person</Text>
            </Pressable>
          </View>
        </View>

        <TextField label="What for" value={what} onChange={setWhat} placeholder="Dinner, cab, groceries…" />
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <MoneyField label={own ? 'Each paid' : 'Amount'} value={amount} onChange={setAmount} symbol={currency === 'INR' ? '₹' : currency} />
            </View>
            <View style={{ flex: 1 }}>
              <DateField label="Date" value={date} quick={false} onChange={(v) => setDate(typeof v === 'string' ? v.slice(0, 10) : today())} />
            </View>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {(allCurrencies ? CURRENCIES : [...new Set(['INR', ...Object.keys(tripRatesOf(os)), currency])]).map((c) => <Choice key={c} label={c} on={currency === c} onPress={() => setCurrency(c)} />)}
            {!allCurrencies ? <Choice label="Other…" a11y="Show every currency" on={false} onPress={() => setAllCurrencies(true)} /> : null}
          </View>
        </View>

        {groups.length ? (
          <View style={{ gap: 10 }}>
            <Caps>Group</Caps>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {groups.map((g) => <Choice key={g.id} label={g.title} on={groupId === g.id} onPress={() => pickGroup(g.id)} />)}
            </View>
          </View>
        ) : null}

        {/* How it is split, in one line; tap to change (Splitwise's "Paid by you and split equally"). */}
        {people.length ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: how }} accessibilityLabel={`${howLine}. ${how ? 'Hide' : 'Change'}`} onPress={() => setHow(!how)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, borderRadius: 20, backgroundColor: t.c.bg.tileRaised, opacity: pressed ? 0.85 : 1 })}>
          <Text style={{ flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{howLine}</Text>
          <Text style={{ fontSize: 14, lineHeight: 18, fontWeight: '700', color: blocks.lime }}>{how ? 'Done' : 'Change'}</Text>
        </Pressable> : null}

        {how && people.length ? <>
        <View style={{ gap: 10 }}>
          <Caps>Paid by</Caps>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {parties.map((p) => <Choice key={p} label={first(p)} on={payer === p} onPress={() => setPayer(p)} />)}
            {people.length ? <Choice label="Each their own" on={own} onPress={() => setPayer(OWN)} /> : null}
          </View>
        </View>

        {!own ? <View style={{ gap: 10 }}>
          <Caps>Divide</Caps>
          <View style={{ flexDirection: 'row', padding: 3, borderRadius: 999, backgroundColor: t.c.bg.tileRaised }}>
            {METHODS.map((m) => (
              <Pressable key={m.value} accessibilityRole="button" accessibilityState={{ selected: method === m.value }} accessibilityLabel={m.a11y} onPress={() => setMethod(m.value)} style={{ flex: 1, height: 38, borderRadius: 999, alignItems: 'center', justifyContent: 'center', backgroundColor: method === m.value ? t.c.fg.primary : 'transparent' }}>
                <Text style={{ fontSize: 13, fontWeight: method === m.value ? '700' : '600', color: method === m.value ? INK : t.c.fg.primary }}>{m.label}</Text>
              </Pressable>
            ))}
          </View>
        </View> : null}

        <View>
          {parties.map((p, i) => (
            <View key={p} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, borderTopWidth: i ? 1 : 0, borderColor: t.c.line }}>
              <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, fontWeight: '600' }}>{name(p)}</Text>
              {payer === p || own ? <Text color="secondary" style={{ fontSize: 12 }}>paid</Text> : null}
              {method !== 'equal' && !own ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 36, paddingHorizontal: 10, borderRadius: 12, backgroundColor: t.c.bg.tileRaised }}>
                  <TextInput accessibilityLabel={`${name(p)}, ${METHODS.find((m) => m.value === method)!.a11y}`} keyboardType="numbers-and-punctuation" value={values[p] ?? ''} onChangeText={(s) => setValues({ ...values, [p]: s.replace(/[^0-9.\-]/g, '') })} placeholder={method === 'shares' ? '1' : '0'} placeholderTextColor={t.c.fg.tertiary} style={{ width: 56, color: t.c.fg.primary, fontSize: 14, textAlign: 'right', paddingVertical: 0 }} />
                  <Text color="secondary" style={{ fontSize: 12 }}>{method === 'percent' ? '%' : method === 'shares' ? '×' : method === 'adjust' ? '±' : currency === 'INR' ? '₹' : currency}</Text>
                </View>
              ) : null}
              <Text style={{ minWidth: 72, textAlign: 'right', fontSize: 15, fontWeight: '700', color: p !== 'me' && payer === 'me' ? blocks.lime : t.c.fg.primary }}>{owed[p] != null ? money(owed[p]!) : '-'}</Text>
            </View>
          ))}
          {left ? <Text accessibilityLiveRegion="polite" style={{ paddingTop: 10, fontSize: 14, lineHeight: 18, fontWeight: '700', textAlign: 'right', fontVariant: ['tabular-nums'], color: left.done ? blocks.lime : t.c.fg.primary }}>{left.text}</Text> : null}
        </View>
        </> : null}

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, paddingHorizontal: 16, borderRadius: 20, backgroundColor: t.c.bg.ground }}>
          <Text color={problem && what.trim() && total ? t.c.alert.coralText : 'secondary'} style={{ flex: 1, fontSize: 13, lineHeight: 17 }}>{problem ?? (own ? `${parties.length} × ${money(each)}, each paid their own: nobody owes.` : !people.length ? 'Just yours: counted in what you spent.' : groupId ? 'Goes to Splitwise in its group when it is linked.' : 'Goes to Splitwise with everyone linked.')}</Text>
          {!problem && net ? <Text style={{ fontSize: 17, fontWeight: '700', color: net > 0 ? blocks.lime : t.c.alert.coralText }}>{net > 0 ? `${money(net)} to you` : `you owe ${money(-net)}`}</Text> : null}
        </View>
        {rate ? <Text color="secondary" style={{ fontSize: 12 }}>{`Counted in rupees at your trip's rate: ${os.format.currency(Math.round(total * rate))}`}</Text> : null}
      </View>
      <PickerSheet visible={picking} onClose={() => setPicking(false)} title="Split with" items={everyone.filter((p) => !people.includes(p.id))} onSelect={(id) => { setPeople([...new Set([...people, id])]); setPicking(false); }} onCreate={(title) => { const p = os.records.create({ object: 'person', title, data: {} }, 'user'); setPeople([...people, p.id]); setPicking(false); }} />
    </Sheet>
  );
}

/**
 * Settle up, Splitwise's way: who paid whom, how much (what is owed, to start
 * with), in a group or between you. It settles their shares oldest first, then
 * what Bills say, and Splitwise gets the payment.
 */
export function SettleSheet({ visible, onClose, personId: start }: { visible: boolean; onClose: () => void; personId?: string }) {
  const os = useOS();
  const t = useTheme();
  const toast = useToast();
  const [personId, setPersonId] = useState<string | null>(null);
  const [theyPaid, setTheyPaid] = useState(true);
  const [amount, setAmount] = useState<number | undefined>();
  const [date, setDate] = useState(today());
  const [picking, setPicking] = useState(false);
  const everyone = useLive((o) => o.records.query('person', {}, { limit: 3000 }).map((p) => ({ id: p.id, title: p.title })), []);
  const bal = useLive((o) => (personId ? balanceWith(o, personId) : 0), [personId]);
  useEffect(() => {
    if (!visible) return;
    setPersonId(start ?? null);
    setDate(today());
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setTheyPaid(bal >= 0);
    setAmount(bal ? Math.abs(Math.round(bal * 100) / 100) : undefined);
  }, [personId, bal]);
  const name = personId ? (os.records.get(personId)?.title ?? 'Someone') : '';
  const first = name.split(' ')[0] ?? '';
  const save = () => {
    if (!personId || !amount) return;
    const r = recordPayment(os, personId, theyPaid ? 'they_owe' : 'i_owe', amount, date);
    toast.show({ message: theyPaid ? `${first} paid you ${os.format.currency(amount)}` : `You paid ${first} ${os.format.currency(amount)}`, icon: 'check', undo: () => undoSettle(os, r) });
    onClose();
  };
  return (
    <Sheet visible={visible} onClose={onClose} title="Settle up" footer={<Button title="Record payment" icon="check" block disabled={!personId || !amount} onPress={save} />}>
      <View style={{ gap: 20 }}>
        <View style={{ gap: 10 }}>
          <Caps>With</Caps>
          <Pressable accessibilityRole="button" accessibilityLabel={personId ? `${name}, change` : 'Pick who'} onPress={() => setPicking(true)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 52, paddingLeft: personId ? 6 : 16, paddingRight: 14, borderRadius: 999, backgroundColor: t.c.bg.tileRaised }}>
            {personId ? <Disc name={name} colorKey={personId} size={40} /> : <Icon name="person" size={18} color={t.c.fg.secondary} />}
            <Text style={{ flex: 1, fontSize: 15, fontWeight: '600' }}>{personId ? name : 'Pick who'}</Text>
            {personId ? <Text color="secondary" style={{ fontSize: 13 }}>{bal > 0 ? `owes you ${os.format.currency(bal)}` : bal < 0 ? `you owe ${os.format.currency(-bal)}` : 'square'}</Text> : null}
          </Pressable>
        </View>
        {personId ? (
          <>
            <View style={{ gap: 10 }}>
              <Caps>Who paid</Caps>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Choice label={`${first} paid you`} on={theyPaid} onPress={() => setTheyPaid(true)} />
                <Choice label={`You paid ${first}`} on={!theyPaid} onPress={() => setTheyPaid(false)} />
              </View>
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <MoneyField label="Amount" value={amount} onChange={setAmount} />
              </View>
              <View style={{ flex: 1 }}>
                <DateField label="Date" value={date} onChange={(v) => setDate(typeof v === 'string' ? v.slice(0, 10) : today())} />
              </View>
            </View>
            <Text color="secondary" style={{ fontSize: 13, lineHeight: 18 }}>Settles their shares oldest first; the rest is a payment between you. Splitwise gets it when they are linked.</Text>
          </>
        ) : null}
      </View>
      <PickerSheet visible={picking} onClose={() => setPicking(false)} title="Settle up with" items={everyone} onSelect={(id) => { setPersonId(id); setPicking(false); }} onCreate={(title) => { setPersonId(os.records.create({ object: 'person', title, data: {} }, 'user').id); setPicking(false); }} />
    </Sheet>
  );
}
