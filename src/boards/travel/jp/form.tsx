import React from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { Party } from '@core/money/split';
import { BILL_CATEGORIES } from '@modules/finance';
import { C } from './shell';
import { CAT_ICON, F, Face, faceColor, Ic, type P } from '../money';

/**
 * The parts Log a spend and Split a receipt are made of (27 Dec, Rutvij: "make
 * it like normalish"): a plain form, each line showing its answer and opening
 * under itself when tapped.
 */

export const HINT = 'rgba(245,245,247,0.55)';

/** What was typed as a number: digits, one point, two decimals (and a leading minus where one makes sense). */
export const num = (s: string, minus = false) => {
  const sign = minus && s.trim().startsWith('-') ? '-' : '';
  const [whole = '', ...rest] = s.replace(/[^\d.]/g, '').split('.');
  return sign + whole.slice(0, 9) + (rest.length ? `.${rest.join('').slice(0, 2)}` : '');
};

/** A line of the form: its name, its answer, and its choices when open. */
export function FormRow({ label, value, open, onToggle, children }: { label: string; value: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: C.line }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} accessibilityState={{ expanded: open }} onPress={onToggle} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 54, opacity: pressed ? 0.7 : 1 })}>
        <Text style={{ color: C.mid, fontSize: 15, lineHeight: 20, fontFamily: F.m }}>{label}</Text>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, textAlign: 'right', color: C.white, fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{value}</Text>
        <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
          <Ic n="down" size={16} color={C.mid} />
        </View>
      </Pressable>
      {open ? <View style={{ gap: 10, paddingBottom: 16 }}>{children}</View> : null}
    </View>
  );
}

export function Chip({ label, on, onPress, icon, a11y }: { label: string; on: boolean; onPress: () => void; icon?: keyof typeof P; a11y?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={a11y ?? label} onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 40, paddingHorizontal: 15, backgroundColor: on ? C.white : C.raised, borderRadius: 20 }}>
      {icon ? <Ic n={icon} size={15} color={on ? C.ink : C.white} /> : null}
      <Text style={{ color: on ? C.ink : C.white, fontSize: 14, lineHeight: 18, fontFamily: F.s }}>{label}</Text>
    </Pressable>
  );
}

export const Chips = ({ children }: { children: React.ReactNode }) => <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</View>;

export const catName = (cat: string | null | undefined) => BILL_CATEGORIES.find((c) => c.value === cat)?.label ?? 'Other';

/** The spend's category; Flights only where it is one already. */
export function CategoryChips({ value, flights, onPick }: { value: string; flights: boolean; onPick: (c: string) => void }) {
  return (
    <Chips>
      {BILL_CATEGORIES.filter((c) => c.value !== 'flights' || flights).map((c) => (
        <Chip key={c.value} label={c.label} icon={c.value === 'other' ? undefined : CAT_ICON[c.value]} on={c.value === value} onPress={() => onPick(c.value)} />
      ))}
    </Chips>
  );
}

/** The trip's people, one picked. */
export function PayerChips({ parties, names, value, onPick }: { parties: Party[]; names: Record<Party, string>; value: Party | null; onPick: (p: Party) => void }) {
  return parties.map((p) => {
    const on = p === value;
    return (
      <Pressable key={p} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`Paid by ${names[p] ?? 'Someone'}`} onPress={() => onPick(p)} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 40, paddingLeft: 5, paddingRight: 14, backgroundColor: on ? C.white : C.raised, borderRadius: 20 }}>
        <Face name={names[p] ?? '?'} color={faceColor(parties, p)} size={30} font={10} />
        <Text style={{ color: on ? C.ink : C.white, fontSize: 14, fontFamily: F.s }}>{names[p] ?? 'Someone'}</Text>
      </Pressable>
    );
  });
}

/** A person on a line of their own, with what they pay or owe on the right. */
export function PersonLine({ name, color, dim, children }: { name: string; color: string; dim?: boolean; children: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, opacity: dim ? 0.55 : 1 }}>
      <Face name={name} color={color} size={30} font={11} />
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: C.white, fontSize: 15, fontFamily: F.s }}>{name}</Text>
      {children}
    </View>
  );
}

/** A small number box at the end of a person's line. */
export function NumBox({ value, onChange, label, unit, minus }: { value: string; onChange: (v: string) => void; label: string; unit: string; minus?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, width: 116, height: 42, paddingHorizontal: 12, backgroundColor: C.raised, borderRadius: 14 }}>
      <Text style={{ color: C.mid, fontSize: 14, fontFamily: F.s }}>{unit}</Text>
      <TextInput value={value} onChangeText={(v) => onChange(num(v, minus))} keyboardType={minus ? 'numeric' : 'decimal-pad'} placeholder="0" placeholderTextColor={HINT} accessibilityLabel={label} style={{ flex: 1, minWidth: 0, padding: 0, textAlign: 'right', color: C.white, fontSize: 16, fontVariant: ['tabular-nums'], fontFamily: F.b }} />
    </View>
  );
}

/** Days to pick from, in one row that scrolls. */
export function DayChips({ days, value, label, onPick }: { days: string[]; value: string; label: (d: string) => string; onPick: (d: string) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ marginHorizontal: -20 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 20 }}>
      {days.map((d) => <Chip key={d} label={label(d)} on={d === value} a11y={`On ${label(d)}`} onPress={() => onPick(d)} />)}
    </ScrollView>
  );
}

/** The one main button at the foot of the sheet. */
export function SaveButton({ label = 'Save', disabled, onPress }: { label?: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => ({ justifyContent: 'center', alignItems: 'center', height: 52, backgroundColor: C.lime, borderRadius: 999, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      <Text style={{ color: C.ink, fontSize: 16, lineHeight: 20, fontFamily: F.s }}>{label}</Text>
    </Pressable>
  );
}

export const FormError = ({ children }: { children: string | null }) => (children ? <Text accessibilityLiveRegion="polite" style={{ color: C.coral, fontSize: 14, lineHeight: 19, textAlign: 'center', fontFamily: F.s }}>{children}</Text> : null);
