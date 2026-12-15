import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Sheet } from '@ui/kit';
import { C } from './shell';
import { Btn, Chip, Ico, P } from './bookparts';

/**
 * The trip app's 済 sheets (Mark paid on a stay, Mark booked on a ticket):
 * how much, who paid, and whether it goes into Settle up, split between
 * everyone it covers. A leaf, shared by the booking page and Bookings' tickets.
 */

/** Mark paid (the trip app's 済 sheet): how much, who paid, and whether it goes into Settle up, split between everyone it covers. */
export function MarkPaid({ visible, onClose, title, left, currency, people, fmt, onSave, booked }: { visible: boolean; onClose: () => void; title: string; left: number; currency: string; people: Array<{ id: string; name: string }>; fmt: (n: number) => string; onSave: (x: { amount: number; payer: string; settle: boolean }) => void; /** Mark booked (a ticket): what it cost everyone, not what is still to pay. */ booked?: boolean }) {
  const [amountText, setAmountText] = useState('');
  const [payer, setPayer] = useState('me');
  const [settle, setSettle] = useState(true);
  const amount = Number(amountText.replace(/,/g, '')) || 0;
  const round = (n: number) => (currency === 'JPY' ? Math.round(n) : Math.round(n * 100) / 100);
  return (
    <Sheet visible={visible} onClose={onClose} title={`${booked ? 'Mark booked' : 'Mark paid'} · ${title}`}>
      <View style={{ gap: 14, paddingBottom: 8 }}>
        {booked ? null : <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', padding: 14, borderRadius: 16, backgroundColor: 'rgba(246,181,71,0.14)' }}>
          <Text style={{ color: '#F6B547', fontSize: 14, fontFamily: 'PlusJakartaSans_600SemiBold' }}>Still to pay</Text>
          <Text style={{ color: '#F6B547', fontSize: 22, fontVariant: ['tabular-nums'], fontFamily: 'PlusJakartaSans_800ExtraBold' }}>{fmt(left)}</Text>
        </View>}
        <Text style={{ color: C.mid, fontSize: 12, fontFamily: 'PlusJakartaSans_600SemiBold' }}>{booked ? `PAID FOR EVERYONE (${currency})` : `AMOUNT PAID (${currency})`}</Text>
        <TextInput value={amountText} onChangeText={setAmountText} keyboardType="decimal-pad" placeholder={String(round(left))} placeholderTextColor={C.low} style={{ height: 50, paddingHorizontal: 16, borderRadius: 16, backgroundColor: C.raised, color: C.white, fontSize: 20, fontFamily: 'PlusJakartaSans_700Bold' }} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {(booked ? [] : [['All of it', left], ['Half', left / 2]]).map(([l, v]) => <Chip key={String(l)} label={String(l)} h={34} onPress={() => setAmountText(String(round(Number(v))))} />)}
        </View>
        <Text style={{ color: C.mid, fontSize: 12, fontFamily: 'PlusJakartaSans_600SemiBold' }}>WHO PAID</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {people.map((p) => <Chip key={p.id} label={p.name} tone={payer === p.id ? 'lime' : 'raised'} h={40} onPress={() => setPayer(p.id)} />)}
        </View>
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: settle }} onPress={() => setSettle(!settle)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}>
          <View style={{ width: 22, height: 22, borderRadius: 7, alignItems: 'center', justifyContent: 'center', backgroundColor: settle ? C.lime : 'transparent', borderWidth: settle ? 0 : 1.5, borderColor: C.low }}>{settle ? <Ico p={P.check!} size={14} color={C.ink} /> : null}</View>
          <Text style={{ flex: 1, color: C.white, fontSize: 14, lineHeight: 19, fontFamily: 'PlusJakartaSans_500Medium' }}>{`Add to Settle up, split between ${people.map((p) => p.name).join(', ')}`}</Text>
        </Pressable>
        <Btn title={booked ? `Mark booked${amount || left ? ` · ${fmt(amount || left)}` : ''}` : `Mark ${fmt(amount || left)} paid`} icon={P.check} onPress={() => onSave({ amount: amount || left, payer, settle })} />
      </View>
    </Sheet>
  );
}

