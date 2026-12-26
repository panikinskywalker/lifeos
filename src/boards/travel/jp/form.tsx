import React from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { Party } from '@core/money/split';
import { BILL_CATEGORIES } from '@modules/finance';
import { C, money, symOf } from './shell';
import { CAT_ICON, F, Face, faceColor, Ic, type P } from '../money';

/**
 * The parts Log a spend and Split a receipt are made of (27 Dec, Rutvij: "make
 * it like normalish"; then, the same day, that no option may be hidden): a
 * plain form with every choice on screen.
 */

export const HINT = 'rgba(245,245,247,0.55)';

/** What was typed as a number: digits, one point, two decimals (and a leading minus where one makes sense). */
export const num = (s: string, minus = false) => {
  const sign = minus && s.trim().startsWith('-') ? '-' : '';
  const [whole = '', ...rest] = s.replace(/[^\d.]/g, '').split('.');
  return sign + whole.slice(0, 9) + (rest.length ? `.${rest.join('').slice(0, 2)}` : '');
};

/** A part of the form: its name, and its choices, always on screen. */
export const Part = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <View style={{ gap: 9 }}>
    <Text style={{ color: C.mid, fontSize: 13, lineHeight: 17, fontFamily: F.s }}>{label}</Text>
    {children}
  </View>
);

/** What is left while you type, or what the choice means. */
export const Hint = ({ done, children }: { done?: boolean; children: string }) => <Text accessibilityLiveRegion="polite" style={{ color: done ? C.lime : C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{children}</Text>;

export function Chip({ label, on, onPress, icon, a11y }: { label: string; on: boolean; onPress: () => void; icon?: keyof typeof P; a11y?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={a11y ?? label} onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 38, paddingHorizontal: 14, backgroundColor: on ? C.white : C.raised, borderRadius: 20 }}>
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

/** Paid by: several people, each their part · each one what they had themselves. */
export const SEVERAL = '+several';
export const OWN = '+own';

/** Who paid: one person, several with what each paid, or each their own. */
export function PaidBy({ parties, names, value, onPick, paid, onPaid, total, cur }: { parties: Party[]; names: Record<Party, string>; value: Party; onPick: (p: Party) => void; paid: Record<Party, string>; onPaid: (p: Party, v: string) => void; total: number; cur: string }) {
  const sum = paidSum(parties, paid);
  const even = !!total && Math.abs(sum - total) < 0.01;
  return (
    <Part label="Paid by">
      <Chips>
        {parties.map((p) => {
          const on = p === value;
          return (
            <Pressable key={p} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`Paid by ${names[p] ?? 'Someone'}`} onPress={() => onPick(p)} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 38, paddingLeft: 5, paddingRight: 13, backgroundColor: on ? C.white : C.raised, borderRadius: 20 }}>
              <Face name={names[p] ?? '?'} color={faceColor(parties, p)} size={28} font={10} />
              <Text style={{ color: on ? C.ink : C.white, fontSize: 14, fontFamily: F.s }}>{names[p] ?? 'Someone'}</Text>
            </Pressable>
          );
        })}
        <Chip label="Several people" on={value === SEVERAL} onPress={() => onPick(SEVERAL)} />
        <Chip label="Each their own" on={value === OWN} onPress={() => onPick(OWN)} />
      </Chips>
      {value === SEVERAL ? (
        <View>
          {parties.map((p) => (
            <PersonLine key={p} name={names[p] ?? 'Someone'} color={faceColor(parties, p)}>
              <NumBox label={`${names[p] ?? 'Someone'} paid`} unit={symOf(cur).trim()} value={paid[p] ?? ''} onChange={(v) => onPaid(p, v)} />
            </PersonLine>
          ))}
          <Hint done={even}>{!total ? 'Type the total first, then what each paid' : even ? `Adds up to ${money(total, cur)}` : sum < total ? `${money(total - sum, cur)} left of ${money(total, cur)}` : `${money(sum - total, cur)} over ${money(total, cur)}`}</Hint>
        </View>
      ) : null}
    </Part>
  );
}

export const paidSum = (parties: Party[], paid: Record<Party, string>) => parties.reduce((a, p) => a + (Number(paid[p]) || 0), 0);
/** What each of several people paid, as numbers, the ones who paid nothing left out. */
export const payersOf = (parties: Party[], paid: Record<Party, string>) => Object.fromEntries(parties.filter((p) => Number(paid[p]) > 0).map((p) => [p, Number(paid[p])]));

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
