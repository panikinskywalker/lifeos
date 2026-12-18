import React from 'react';
import { Pressable, View } from 'react-native';
import type { Filing } from '@core/repo/filingRepo';
import { useLive, useOS } from '@ui/hooks';
import { useTheme } from '@ui/theme/ThemeProvider';
import { Icon, Text, useToast } from '@ui/kit';
import { TRIP_CHARGE, confirmBookingCharge, undoBookingCharge, type ChargeAsk, type TravelEvent } from '@modules/travel';

/** A 48-high answer: lime for the likely one, grey for the rest. */
function Answer({ title, lime, onPress }: { title: string; lime?: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={({ pressed }) => ({ flexGrow: 1, flexBasis: '30%', minHeight: 48, paddingHorizontal: 14, borderRadius: 999, backgroundColor: lime ? t.c.accent.mustard : t.c.bg.tileRaised, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}>
      <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 18, fontWeight: '700', color: lime ? t.c.accent.mustardInk : t.c.fg.primary }}>{title}</Text>
    </Pressable>
  );
}

/** "Is ₹35,000 Sakura Hostel, for Japan?": Yes marks it paid and splits it in Settle up; Not this leaves the payment yours. */
function ChargeCard({ filing }: { filing: Filing }) {
  const os = useOS();
  const t = useTheme();
  const toast = useToast();
  const v = useLive((o) => {
    const a = filing.before as unknown as (ChargeAsk & { done?: boolean }) | null;
    const e = a?.eventId ? o.records.get<TravelEvent>(a.eventId) : null;
    const tx = a ? o.records.get<{ amount: number }>(a.txId) : null;
    const who = e ? (e.data.kind === 'ticket' && (e.data.personIds ?? []).length ? e.data.personIds! : ['me', ...(e.data.personIds ?? [])]) : ['me'];
    return { spend: !a?.eventId, answered: !!a?.done, inSettle: !!a?.billId && !(a as { made?: boolean }).made, n: who.length, amount: tx?.data.amount ?? 0, names: who.map((p) => (p === 'me' ? 'you' : (o.records.get(p)?.title ?? 'someone').split(' ')[0])) };
  }, [filing.id, filing.before]);
  const each = v.n ? v.amount / v.n : v.amount;
  const yes = () => {
    if (confirmBookingCharge(os, filing.id)) toast.show({ message: `Paid · in Settle up, ${os.format.currency(Math.round(each))} each`, icon: 'check', undo: () => undoBookingCharge(os, filing.id) });
  };
  return (
    <View style={{ padding: 18, borderRadius: 28, backgroundColor: t.c.bg.tile, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name="airplane" size={16} color={t.c.accent.mustard} />
        <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: '700', letterSpacing: 0.9, color: t.c.accent.mustard }}>{v.spend ? 'A TRIP SPEND, PAID?' : 'A BOOKING, PAID?'}</Text>
      </View>
      <Text style={{ fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.2 }}>{filing.label}</Text>
      <Text color="secondary" style={{ fontSize: 14, lineHeight: 20 }}>
        {v.answered
          ? v.inSettle ? 'Tied to it in Settle up, paid by you. Only your part counts as your spending.' : `Marked paid by you · split between ${v.names.join(', ')} in Settle up, and on Splitwise.`
          : v.inSettle
            ? 'It’s in Settle up already. Yes ties this payment to it, paid by you, so only your part counts as your spending (and Splitwise shows you paid).'
            : v.n > 1
            ? `Yes marks it paid by you and splits it between ${v.names.join(', ')}: ${os.format.currency(Math.round(each))} each, in Settle up and on Splitwise. Only your part counts as your spending.`
            : 'Yes marks it paid by you and keeps the payment as the booking.'}
      </Text>
      {filing.flag ? <Text color="secondary" style={{ fontSize: 13, lineHeight: 18 }}>{filing.flag}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {v.answered ? (
          <>
            <Answer title="Looks right" lime onPress={() => os.filings.setChecked(filing.id)} />
            <Answer title="Undo" onPress={() => undoBookingCharge(os, filing.id)} />
          </>
        ) : (
          <>
            <Answer title="Yes" lime onPress={yes} />
            <Answer title="Not this" onPress={() => { os.filings.setChecked(filing.id); toast.show({ message: 'Left as yours', icon: 'check', undo: () => os.filings.setChecked(filing.id, false) }); }} />
          </>
        )}
      </View>
    </View>
  );
}

export const travelCheckCards = { [TRIP_CHARGE]: ChargeCard };
