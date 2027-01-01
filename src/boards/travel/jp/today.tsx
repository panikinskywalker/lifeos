import React, { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import Svg, { Circle, Path, Polygon, Rect } from 'react-native-svg';
import { useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import {
  addDay, cashNeed, checklistOf, dayAgenda, dayMoney, dayPlans, dayView, departOf, dueOnTrip, happeningOn, hm, isDone, isoOf, lastConnection, leaveBy, moneyOf, nextLeg, nightsOf, nightsWord, notesOf,
  stampsOf, stampToday, stopNormals, stopPin, thingsAt, thingStatus, tripDays, type AgendaItem, spendRows, tripBalances, tripParties, type OutingData, type SpendRow, type Sky, type StopData, type TaskLike, type TravelEvent, type TripData,
} from '@modules/travel';
import { toggleTask, type TaskData } from '@modules/projects';
import { useLive } from '@ui/hooks';
import { useToast } from '@ui/kit';
import { Anim, JP_SANS, JP_SERIF, MONO } from './kit';
import { CAT_COLOR, CAT_ICON, catLabel, dayMonth, Face, faceColor, Ic, LogRow, SwMark, useNames, useSw } from '../money';
import { C, DotMatrix, goTrip, isJapan, money, TripHeader, TripScreen, tripRoutes, useShow } from './shell';

/**
 * The trip page while you are away (rebuilt 1 Jan, Rutvij: "I am only using it
 * for Money"): what you have left today, Log a spend, who owes whom and the
 * latest spends. The day, tonight's stay and tomorrow sit under one row that opens.
 */

/* ------------------------------------------------------------------ */
/* Shared pieces (the recap uses them too)                              */
/* ------------------------------------------------------------------ */

export const STOP_HEX: Record<string, string> = { green: '#5FD08A', teal: '#4CC9D4', indigo: '#8C9DFF', persimmon: '#FF9A4D', wood: '#C99A6E', plum: '#E08BC8', crimson: '#FF6B7A', gold: '#F2C94C', sky: '#6CC6FF', slate: '#9FB0C8' };

export const hexOf = (color: string | null | undefined, fallback = '#9FB0C8') => (color ? STOP_HEX[color] ?? (color.startsWith('#') ? color : fallback) : fallback);

export const P = {
  chevR: ['m9 18 6-6-6-6'],
  check: ['M20 6 9 17l-5-5'],
  plus: ['M5 12h14', 'M12 5v14'],
  train: ['M8 3.1V7a4 4 0 0 0 8 0V3.1', 'm9 15-1-1', 'm15 15 1-1', 'M9 19c-2.8 0-5-2.2-5-5v-4a8 8 0 0 1 16 0v4c0 2.8-2.2 5-5 5Z', 'm8 19-2 3', 'm16 19 2 3'],
  bus: ['M8 6v6', 'M15 6v6', 'M2 12h19.6', 'M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3', 'M9 18h5'],
  trash: ['M3 6h18', 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6', 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'],
  snow: ['m20 16-4-4 4-4', 'm4 8 4 4-4 4', 'm16 4-4 4-4-4', 'm8 20 4-4 4 4', 'M2 12h20', 'M12 2v20'],
  sun: ['M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41'],
  cloud: ['M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z'],
  rain: ['M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242', 'M16 14v6', 'M8 14v6', 'M12 16v6'],
  moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
  yen: ['M12 9.5V21', 'm6 3 6 7 6-7', 'M6 15h12', 'M6 11h12'],
  wallet: ['M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1', 'M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4'],
  sliders: ['M21 4h-7', 'M10 4H3', 'M21 12h-9', 'M8 12H3', 'M21 20h-5', 'M12 20H3', 'M14 2v4', 'M8 10v4', 'M16 18v4'],
  expand: ['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7'],
  copy: ['M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
  calendar: ['M8 2v4', 'M16 2v4', 'M3 10h18'],
  timer: ['M10 2h4', 'm12 14 3-3'],
  sparkle: ['M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z'],
};

/** A Lucide-style stroke icon from path data (and any circles or rects as children). */
export function Ico({ d = [], size = 18, color = C.white, width = 2, children }: { d?: string[]; size?: number; color?: string; width?: number; children?: React.ReactNode }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
      {d.map((x) => <Path key={x} d={x} />)}
      {children}
    </Svg>
  );
}

/** The 11 px caps label the artboards put over a card. */
export const Label = ({ children, color = C.low }: { children: React.ReactNode; color?: string }) => <Text numberOfLines={1} style={{ flexShrink: 1, color, fontSize: 11, lineHeight: 14, letterSpacing: 0.9, fontVariant: ['tabular-nums'], fontFamily: 'PlusJakartaSans_600SemiBold' }}>{children}</Text>;

/** A card's 17 px title and its 13 px line. */
export function CardHead({ title, sub, right }: { title: string; sub?: string | null; right?: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 0 }}>
      <View style={{ flexGrow: 1, flexShrink: 1, gap: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: C.white, fontSize: 17, lineHeight: 22, letterSpacing: -0.2, fontFamily: 'PlusJakartaSans_600SemiBold' }}>{title}</Text>
        {sub ? <Text numberOfLines={1} style={{ color: C.mid, fontSize: 13, lineHeight: 17, fontFamily: 'PlusJakartaSans_500Medium' }}>{sub}</Text> : null}
      </View>
      {right}
    </View>
  );
}

/** A small pill (26 px), lime tint by default. */
export function Pill({ label, tone = 'lime', icon, onPress, height = 26 }: { label: string; tone?: 'lime' | 'grey' | 'coral'; icon?: React.ReactNode; onPress?: () => void; height?: number }) {
  const bg = tone === 'lime' ? 'rgba(215,245,92,0.16)' : tone === 'coral' ? 'rgba(255,92,71,0.18)' : C.raised;
  const fg = tone === 'lime' ? C.lime : tone === 'coral' ? '#FF8A7A' : C.mid;
  return (
    <Pressable disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: 5, height, paddingHorizontal: height < 24 ? 9 : 11, backgroundColor: bg, borderRadius: 999 }}>
      {icon}
      <Text numberOfLines={1} style={{ color: fg, fontSize: height < 24 ? 11 : 12, lineHeight: 16, fontVariant: ['tabular-nums'], fontFamily: 'PlusJakartaSans_600SemiBold' }}>{label}</Text>
    </Pressable>
  );
}

/** An eki stamp: the stop's mark in mincho on its colour, tilted, with the inked ring. */
export function StampDisc({ mark, color, size = 52, faded }: { mark: string; color: string; size?: number; faded?: boolean }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: faded ? 'transparent' : color, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '-8deg' }], borderWidth: faded ? 1.5 : 0, borderStyle: faded ? 'dashed' : 'solid', borderColor: 'rgba(11,11,13,0.25)', boxShadow: faded ? undefined : `inset 0 0 0 ${Math.round(size * 0.06)}px ${color}, inset 0 0 0 ${Math.round(size * 0.1)}px rgba(11,11,13,0.55)` }}>
      <Text style={{ color: faded ? 'rgba(11,11,13,0.3)' : C.ink, fontSize: Math.round(size * 0.46), lineHeight: Math.round(size * 0.5), fontFamily: JP_SERIF, fontWeight: '800' }}>{mark}</Text>
    </View>
  );
}

export const dLabel = (day: string, week = true) => {
  const d = new Date(`${day}T12:00:00`);
  return `${week ? `${WEEK[d.getDay()]} ` : ''}${d.getDate()} ${MON[d.getMonth()]}`;
};

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The time now, ticking each second; a preview's fixed moment ticks on from where it was set. */
export function useClock(fixed?: number): number {
  const start = useRef(Date.now()).current;
  const [t, setT] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setT(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return fixed != null ? fixed + (t - start) : t;
}

/** The stop's name in its script (when the japan look has one), else its name. */
const localOf = (s: ObjectRecord<StopData> | null | undefined, jp: boolean) => (s ? (jp && s.data.localName ? s.data.localName : s.title) : '');

const isLocal = (s: ObjectRecord<StopData> | null | undefined, jp: boolean) => !!s && jp && !!s.data.localName;

const card = (bg: string = C.tile, radius = 28, pad = 16) => ({ backgroundColor: bg, borderRadius: radius, padding: pad, overflow: 'hidden' as const });

export const SkyIcon = ({ sky, size = 18, color }: { sky: Sky | 'moon'; size?: number; color?: string }) =>
  sky === 'sun' ? <Ico d={P.sun} size={size} color={color ?? '#F2C94C'}><Circle cx={12} cy={12} r={4} /></Ico> : sky === 'snow' ? <Ico d={P.snow} size={size} color={color ?? '#9AD0FF'} /> : sky === 'rain' ? <Ico d={P.rain} size={size} color={color ?? '#9AD0FF'} /> : sky === 'moon' ? <Ico d={P.moon} size={size} color={color ?? '#C9A7F5'} /> : <Ico d={P.cloud} size={size} color={color ?? C.mid} />;

const TAG: Record<NonNullable<AgendaItem['tag']>, { label: string; tone: 'lime' | 'grey' | 'coral' }> = { cash: { label: 'Cash', tone: 'grey' }, idea: { label: 'Idea', tone: 'grey' }, want: { label: 'Want to', tone: 'grey' }, planned: { label: 'Planned', tone: 'lime' }, 'heads-up': { label: 'Heads up', tone: 'coral' } };

function LeaveBy({ d, leave }: { d: D; leave: NonNullable<ReturnType<typeof leaveBy>> }) {
  const s = leave.seconds;
  const digits = s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}m ${s % 60}s`;
  const spoken = s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
  const from = d.v.checkOuts[0] ? 'the stay' : d.here?.title ?? 'here';
  const what = leave.what ? leave.what.split(/,\s*/).slice(1).join(', ') || leave.note || leave.what : leave.note;
  const mapsTo = leaveTo(d, leave.what);
  return (
    <Anim k="jr" delay={290} style={[card(C.lime, 28, 18), { gap: 12 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Text style={{ color: C.ink, fontSize: 11, lineHeight: 14, letterSpacing: 0.9, fontFamily: 'PlusJakartaSans_600SemiBold' }}>{`LEAVE ${from === 'the stay' ? 'THE STAY' : from.toUpperCase()} IN`}</Text>
        <View style={{ flexGrow: 1 }} />
        <Ico d={P.timer} size={18} color={C.ink}><Circle cx={12} cy={14} r={8} /></Ico>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 14 }}>
        <DotMatrix text={digits} color={C.ink} pitch={5} dim={0.12} label={`Leave in ${spoken}`} />
        <View style={{ flexShrink: 1, gap: 2, paddingBottom: 2 }}>
          <Text style={{ color: C.ink, fontSize: 15, fontFamily: 'PlusJakartaSans_800ExtraBold' }}>{`by ${leave.time}`}</Text>
          {what ? <Text numberOfLines={2} style={{ color: 'rgba(11,11,13,0.62)', fontSize: 12, lineHeight: 15, fontFamily: 'PlusJakartaSans_600SemiBold' }}>{what}</Text> : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Pressable accessibilityRole="button" onPress={() => void Linking.openURL(mapsTo)} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, height: 44, borderRadius: 999, backgroundColor: C.ink, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          <Svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke={C.lime} strokeWidth={2} strokeLinejoin="round"><Polygon points="3 11 22 2 13 21 11 13 3 11" /></Svg>
          <Text style={{ color: C.white, fontSize: 14, lineHeight: 20, fontFamily: 'PlusJakartaSans_600SemiBold' }}>Take me there</Text>
        </Pressable>
      </View>
    </Anim>
  );
}

/** Where "Take me there" goes: the station the first step walks to, else the first leg's station, else tonight's stop. */
function leaveTo(d: D, what: string | null) {
  const leg = d.journey ? nextLeg(d.journey, 0) : null;
  const walk = /\b(?:walk|taxi)\b[^,]*?\bto\s+([^,(|]+)/i.exec(what ?? '')?.[1]?.trim();
  const q = walk ?? (leg?.from ? `${leg.from} station` : d.there?.title ?? d.t.data.destination);
  const near = d.here?.title && !q.toLowerCase().includes(d.here.title.toLowerCase()) ? ` ${d.here.title}` : '';
  return `https://www.google.com/maps/dir/?api=1&travelmode=transit&destination=${encodeURIComponent(`${q}${near}`)}`;
}

function LastConnection({ title, body, bus, onPress }: { title: string; body: string; bus: boolean; onPress: () => void }) {
  return (
    <Anim k="jr" delay={410}>
      <Pressable accessibilityRole="button" onPress={onPress} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 14, backgroundColor: 'rgba(255,92,71,0.18)', borderRadius: 20 }}>
        <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: '#FF5C47', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          {bus ? (
            <Ico d={P.bus} size={16} color={C.ink}><Circle cx={7} cy={18} r={2} /><Circle cx={16} cy={18} r={2} /></Ico>
          ) : (
            <Ico d={P.train} size={16} color={C.ink} />
          )}
        </View>
        <View style={{ flexShrink: 1, minWidth: 0 }}>
          <Text style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: 'PlusJakartaSans_700Bold' }}>{title}</Text>
          {body ? <Text numberOfLines={3} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: 'PlusJakartaSans_400Regular' }}>{body}</Text> : null}
        </View>
      </Pressable>
    </Anim>
  );
}

/* The stamp collected this morning (JP-Parts 16): it presses in. */
function StampCollected({ stamp, total, onPress }: { stamp: NonNullable<ReturnType<typeof stampToday>>; total: number; onPress: () => void }) {
  const about = stamp.stop.data.about?.split(/[.;\n]/)[0]?.trim();
  const sub = [`${stamp.index} of ${total}`, [nightsWord(stamp.nights), about && about.length <= 28 ? about.charAt(0).toLowerCase() + about.slice(1) : null].filter(Boolean).join(', ')].join(' · ');
  return (
    <Anim k="jr" delay={1000}>
      <Pressable accessibilityRole="button" onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingLeft: 10, paddingRight: 14, backgroundColor: C.white, borderRadius: 22 }}>
        <Anim k="jstamp" style={{ flexShrink: 0 }}>
          <StampDisc mark={stamp.mark} color={hexOf(stamp.color)} size={40} />
        </Anim>
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: C.ink, fontSize: 14, fontFamily: 'PlusJakartaSans_800ExtraBold' }}>
            {`${stamp.stop.title} stamp collected`}
          </Text>
          <Text numberOfLines={1} style={{ color: 'rgba(11,11,13,0.62)', fontSize: 12, fontFamily: 'PlusJakartaSans_600SemiBold' }}>{sub}</Text>
        </View>
        <Text style={{ color: C.ink, fontSize: 13, fontFamily: 'PlusJakartaSans_800ExtraBold' }}>Open</Text>
      </Pressable>
    </Anim>
  );
}

/* Tomorrow (JP-Parts 51): where you go next, when you leave, its weather. */
function Tomorrow({ d, jp }: { d: D; jp: boolean }) {
  const router = useRouter();
  const tm = d.tomorrow!;
  const j = tm.journey;
  const dep = j ? departOf(j) : null;
  const leave = dep ? hm(dep) : null;
  const to = tm.to;
  const n = stopNormals(to ?? d.there, tm.day);
  const last = tm.day === d.t.data.endDate;
  const sub = j ? `${tm.from?.title ?? '?'} → ${to?.title ?? '?'}${j.data.takes ? ` · ≈ ${j.data.takes.replace(/^≈\s*/, '')}` : ''}${j.data.mode ? ` by ${j.data.mode.replace(/\s*\+\s*/, ' and ')}` : ''}` : last ? 'The last day · flying home' : `Another day in ${to?.title ?? d.there?.title ?? 'town'}`;
  const first = j ? stepsOfFirst(j) : null;
  const text = tm.plan ?? ([first, ...tm.things].filter(Boolean).join(' · ') || (j ? '' : 'Nothing planned yet.'));
  const big = (s: ObjectRecord<StopData> | null | undefined, color: string) => (
    <Text numberOfLines={1} style={{ flexShrink: 1, color, fontSize: isLocal(s, jp) ? 22 : 18, fontFamily: isLocal(s, jp) ? JP_SANS : 'PlusJakartaSans_800ExtraBold', fontWeight: '900' }}>{localOf(s, jp)}</Text>
  );
  const weather = n ? (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <SkyIcon sky={n.sky} size={16} />
      <Text style={{ color: C.white, fontSize: 14, fontVariant: ['tabular-nums'], fontFamily: 'PlusJakartaSans_700Bold' }}>{`${n.hi}° / ${n.lo}°`.replace(/-/g, '−')}</Text>
    </View>
  ) : null;
  return (
    <Anim k="jr" delay={470}>
      <Pressable accessibilityRole="button" onPress={() => router.push(tripRoutes.day(d.t.id, tm.day))} style={[card(C.tile, 28), { gap: 10 }]}>
        <CardHead title={`Tomorrow · ${dLabel(tm.day)}`} sub={sub} right={leave ? <Pill label={`leave ${leave}`} /> : j ? null : weather} />
        {j ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {j && tm.from ? (
              <>
                {big(tm.from, C.white)}
                <Ico d={P.chevR} size={16} color={C.low} />
              </>
            ) : null}
            {j && to ? big(to, hexOf(to.data.color)) : null}
            <View style={{ flexGrow: 1 }} />
            {weather}
          </View>
        ) : null}
        {text ? <Text numberOfLines={4} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: 'PlusJakartaSans_500Medium' }}>{text}</Text> : null}
      </Pressable>
    </Anim>
  );
}

function stepsOfFirst(j: ObjectRecord<TravelEvent>): string | null {
  const s = (j.data.steps ?? '').split('\n').map((x) => x.trim()).filter(Boolean)[0];
  return s ? s.replace(/^≈?\d{1,2}:\d{2}\s+/, '').split(/\s+\|\s+/)[0]! : null;
}

/* ------------------------------------------------------------------ */
/* The page                                                            */
/* ------------------------------------------------------------------ */

const J = 'PlusJakartaSans_';

export function TodayPage({ trip, ctx, now: fixed }: { trip: ObjectRecord<TripData>; ctx: LifeOSContext; now?: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const now = useClock(fixed);
  const minute = Math.floor(now / 60_000);
  const d = useLive(
    (os) => {
      const t = os.records.get<TripData>(trip.id) ?? trip;
      const at = minute * 60_000;
      const today = isoOf(at);
      const nights = nightsOf(os, t);
      const v = dayView(os, t, today, nights);
      const stop = (id: string | null | undefined) => (id ? os.records.get<StopData>(id) ?? null : null);
      const journey = v.journeys[0] ?? null;
      const here = stop(journey?.data.fromStopId) ?? stop(v.fromStopId) ?? stop(v.stopId);
      const there = stop(journey?.data.toStopId) ?? stop(v.stopId) ?? here;
      const tomorrow = addDay(today, 1);
      const tv = t.data.endDate && tomorrow <= t.data.endDate ? dayView(os, t, tomorrow, nights) : null;
      const tj = tv?.journeys[0] ?? null;
      const plans = dayPlans(os, t.id);
      const agenda = dayAgenda(os, t, today, at, nights);
      const onDay = new Set(agenda.items.map((x) => x.ref));
      const at0 = stop(v.stopId) ?? there;
      return {
        t,
        today,
        nights,
        v,
        journey,
        here,
        there,
        stay: (v.night?.stayId ? os.records.get<TravelEvent>(v.night.stayId) : null) ?? null,
        agenda,
        stamps: stampsOf(os, t, today, nights),
        cash: cashNeed(os, t, today, 5),
        money: dayMoney(os, t, 'me', at),
        tasks: dueOnTrip(checklistOf(os, t.id), t.data.startDate ?? today, today),
        ideas: at0 ? thingsAt(os, at0).filter((x) => ['planned', 'want'].includes(thingStatus(x)) && !onDay.has(x.id)).slice(0, 3) : [],
        plan: plans.get(today) ?? null,
        // Your notes that name today ("The 16 Mar moving day…").
        notes: notesOf(os, t.id).filter((x) => new RegExp(`\\b0?${Number(today.slice(8))} ${MON[Number(today.slice(5, 7)) - 1]}`, 'i').test(`${x.title} ${x.data.notes ?? ''}`)),
        happening: happeningOn(os, t, today, v.stopId).events[0] ?? null,
        tomorrow: tv ? { day: tomorrow, v: tv, things: dayAgenda(os, t, tomorrow, at, nights).items.filter((x) => x.kind === 'thing').slice(0, 3).map((x) => x.title), journey: tj, from: stop(tj?.data.fromStopId) ?? there, to: stop(tj?.data.toStopId) ?? stop(tv.stopId), plan: plans.get(tomorrow) ?? null } : null,
        spends: spendRows(os, t, at).filter((x) => !x.booking && x.date <= today).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4),
        debts: tripBalances(os, t).debts.filter((x) => (x.from === 'me' || x.to === 'me') && x.amount > 0.5).sort((a, b) => b.amount - a.amount),
        shared: tripParties(t).length > 1,
        pin: stopPin(os, there) ?? stopPin(os, here),
      };
    },
    [trip.id, minute],
  );
  const jp = isJapan(d.t);
  const moving = !!d.journey && !!d.here && !!d.there && d.here.id !== d.there.id;
  const leave = d.journey && moving ? leaveBy(d.journey, now) : null;
  const waiting = !!leave && leave.seconds > 0;
  const last = d.journey ? lastConnection(d.journey) : null;
  const lastAhead = last && (!last.time || last.time.replace('≈', '').padStart(5, '0') > hm(now)) ? last : null;
  const stamp = jp ? stampToday(d.stamps, d.today) : null;
  const travel = () => router.push(tripRoutes.day(d.t.id, d.today, 'travel'));
  const what = waiting && leave ? `Leave by ${leave.time}` : d.agenda.rest[0] ? [d.agenda.rest[0].time, d.agenda.rest[0].title].filter(Boolean).join(' ') : d.stay ? `Tonight: ${d.stay.title.replace(/^Stay · /, '')}` : 'Nothing else planned today';
  return (
    <TripScreen tripId={trip.id} active="overview">
      <TripHeader trip={d.t} label={`Day ${d.v.index} of ${tripDays(d.t.data) ?? d.nights.length}`} />
      <SpentToday d={d} />
      <LogRow tripId={d.t.id} />
      <Owed d={d} />
      <Latest d={d} />
      <Anim k="jr" delay={350}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((x) => !x)} style={({ pressed }) => [card(C.tile, 24), { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 68, opacity: pressed ? 0.85 : 1 }]}>
          <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{d.there ? `Today in ${d.there.title}` : 'Today'}</Text>
            <Text numberOfLines={1} style={{ color: waiting ? C.lime : C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: `${J}500Medium` }}>{what}</Text>
          </View>
          <Text style={{ flexShrink: 0, color: C.mid, fontSize: 13, fontFamily: `${J}600SemiBold` }}>{open ? 'Hide' : 'Show'}</Text>
        </Pressable>
      </Anim>
      {open ? (
        <>
          {waiting && leave ? <LeaveBy d={d} leave={leave} /> : null}
          {lastAhead ? <LastConnection title={lastAhead.title} body={lastAhead.body} bus={/\bbus\b/i.test(lastAhead.title + lastAhead.body)} onPress={travel} /> : null}
          <YourDay d={d} ctx={ctx} />
          {d.stay ? <Tonight d={d} jp={jp} /> : null}
          {d.tomorrow ? <Tomorrow d={d} jp={jp} /> : null}
          {stamp ? <StampCollected stamp={stamp} total={d.stamps.length} onPress={() => router.push(tripRoutes.stop(stamp.stop.id))} /> : null}
        </>
      ) : null}
    </TripScreen>
  );
}

/** What the page reads. */
type D = {
  t: ObjectRecord<TripData>;
  today: string;
  nights: ReturnType<typeof nightsOf>;
  v: ReturnType<typeof dayView>;
  journey: ObjectRecord<TravelEvent> | null;
  here: ObjectRecord<StopData> | null;
  there: ObjectRecord<StopData> | null;
  stay: ObjectRecord<TravelEvent> | null;
  agenda: ReturnType<typeof dayAgenda>;
  stamps: ReturnType<typeof stampsOf>;
  cash: ReturnType<typeof cashNeed>;
  money: ReturnType<typeof dayMoney>;
  spends: SpendRow[];
  debts: ReturnType<typeof tripBalances>['debts'];
  shared: boolean;
  tasks: ObjectRecord<TaskLike>[];
  ideas: ObjectRecord<OutingData>[];
  plan: string | null;
  notes: ObjectRecord<TaskLike>[];
  happening: ReturnType<typeof happeningOn>['events'][number] | null;
  tomorrow: { day: string; things: string[]; v: ReturnType<typeof dayView>; journey: ObjectRecord<TravelEvent> | null; from: ObjectRecord<StopData> | null; to: ObjectRecord<StopData> | null; plan: string | null } | null;
  pin: { lat: number; lng: number } | null;
};

/* The day as one list: what is on, what is next, then what is due today to tick. What is done folds away. */
function YourDay({ d, ctx }: { d: D; ctx: LifeOSContext }) {
  const router = useRouter();
  const toast = useToast();
  const [showDone, setShowDone] = useState(false);
  const { rest, done } = d.agenda;
  const plans = rest.filter((x) => x.kind !== 'pack');
  const full = () => router.push(tripRoutes.day(d.t.id, d.today, 'itinerary'));
  const open = (x: AgendaItem) =>
    x.kind === 'pack' ? goTrip(router, tripRoutes.prep(d.t.id, 'packing')) : router.push(x.kind === 'check-in' || x.kind === 'check-out' ? tripRoutes.stay(x.ref!) : tripRoutes.day(d.t.id, d.today, x.kind === 'thing' ? 'itinerary' : 'travel'));
  const tick = (task: ObjectRecord<TaskLike>) => {
    const was = task.status;
    toggleTask(ctx, task as unknown as ObjectRecord<TaskData>);
    if (was !== 'done') toast.show({ message: `${task.title} done`, icon: 'check', undo: () => void ctx.records.update(task.id, { status: was ?? 'todo', data: { completedAt: undefined } }, 'user') });
  };
  const e = d.happening;
  const where = d.there?.title ?? 'town';
  return (
    <Anim k="jr" delay={230} style={[card(C.tile, 28), { gap: 4 }]}>
      <View style={{ paddingBottom: 8 }}>
        <CardHead title="Your day" sub={plans.length ? `${plans.length} still to come` : done.length ? 'nothing else planned' : 'nothing planned yet'} right={<Pill label="Full day" tone="grey" height={34} onPress={full} />} />
      </View>
      {d.plan ? <Text numberOfLines={4} style={{ paddingBottom: 8, color: C.mid, fontSize: 14, lineHeight: 20, fontFamily: `${J}500Medium` }}>{d.plan}</Text> : null}
      {d.notes.map((x) => (
        <Pressable key={x.id} accessibilityRole="button" onPress={() => router.push(`/entity/task/${x.id}` as never)} style={{ paddingBottom: 10, gap: 2 }}>
          <Text style={{ color: C.amber, fontSize: 14, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{x.title}</Text>
          {x.data.notes ? <Text numberOfLines={4} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: `${J}400Regular` }}>{x.data.notes}</Text> : null}
        </Pressable>
      ))}
      {done.length ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showDone }} onPress={() => setShowDone((x) => !x)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
          <View style={{ width: 48, alignItems: 'center' }}><Ico d={P.check} size={16} color={C.lime} /></View>
          <Text style={{ flexGrow: 1, color: C.mid, fontSize: 14, fontFamily: `${J}600SemiBold` }}>{`${done.length} done`}</Text>
          <Text style={{ color: C.mid, fontSize: 13, fontFamily: `${J}600SemiBold` }}>{showDone ? 'Hide' : 'Show'}</Text>
        </Pressable>
      ) : null}
      {(showDone ? [...done, ...rest] : rest).map((x) => <DayRow key={x.key} x={x} onPress={() => open(x)} />)}
      {e ? (
        <Pressable accessibilityRole="button" onPress={() => router.push(`/entity/outing/${e.id}` as never)} style={{ flexDirection: 'row', gap: 12, paddingVertical: 10 }}>
          <Text style={{ width: 48, color: C.mid, fontSize: 13, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>On now</Text>
          <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
            <Text numberOfLines={2} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{e.title}</Text>
            <Text numberOfLines={2} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: `${J}400Regular` }}>{e.data.quietest ? `quietest ${e.data.quietest}` : `an event in ${where} today`}</Text>
          </View>
        </Pressable>
      ) : null}
      {!plans.length && d.ideas.length ? (
        <View style={{ gap: 2, paddingTop: 8 }}>
          <Text style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: `${J}600SemiBold` }}>{`On your list for ${where}`}</Text>
          {d.ideas.map((x) => (
            <Pressable key={x.id} accessibilityRole="button" onPress={() => router.push(`/entity/outing/${x.id}` as never)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}>
              <Text numberOfLines={2} style={{ flexGrow: 1, flexShrink: 1, color: C.white, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{x.title}</Text>
              <Ico d={P.chevR} size={15} color={C.low} />
            </Pressable>
          ))}
        </View>
      ) : null}
      {!plans.length ? (
        <Pressable accessibilityRole="button" onPress={() => router.push(tripRoutes.copilot(d.t.id, `What can we do in ${where} for the rest of today?`))} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 46, marginTop: 8, borderRadius: 999, backgroundColor: C.raised, opacity: pressed ? 0.8 : 1 })}>
          <Ico d={P.sparkle} size={15} color={C.lime} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: C.white, fontSize: 14, fontFamily: `${J}600SemiBold` }}>Suggest something for today</Text>
        </Pressable>
      ) : null}
      {d.tasks.length ? (
        <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: C.line }}>
          {d.tasks.map((x) => {
            const on = isDone(x);
            return (
              <Pressable key={x.id} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={x.title} onPress={() => tick(x)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}>
                <View style={{ width: 48, alignItems: 'center' }}>
                  <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: on ? 0 : 2, borderColor: C.mid, backgroundColor: on ? C.lime : 'transparent', alignItems: 'center', justifyContent: 'center' }}>{on ? <Ico d={P.check} size={14} color={C.ink} /> : null}</View>
                </View>
                <Text numberOfLines={2} style={{ flexGrow: 1, flexShrink: 1, color: on ? C.mid : C.white, fontSize: 15, lineHeight: 20, textDecorationLine: on ? 'line-through' : 'none', fontFamily: `${J}600SemiBold` }}>{x.title}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </Anim>
  );
}

function DayRow({ x, onPress }: { x: AgendaItem; onPress: () => void }) {
  const isNow = x.state === 'now';
  const next = isNow || x.state === 'next';
  const gone = x.state === 'done';
  const tag = x.tag ? TAG[x.tag] : null;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ flexDirection: 'row', gap: 12, paddingVertical: 10, opacity: pressed ? 0.75 : gone ? 0.55 : 1 })}>
      <Text style={{ width: 48, flexShrink: 0, color: next ? C.lime : C.mid, fontSize: x.time ? 14 : 13, lineHeight: 20, fontVariant: ['tabular-nums'], fontFamily: `${J}700Bold` }}>{x.time ?? 'Any'}</Text>
      <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: next ? `${J}700Bold` : `${J}600SemiBold` }}>{x.title}</Text>
        {x.sub ? <Text numberOfLines={3} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: `${J}400Regular` }}>{x.sub}</Text> : null}
        {isNow && x.minutesLeft != null ? <Text style={{ color: C.lime, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: `${J}600SemiBold` }}>{`Now, ${x.minutesLeft} min left`}</Text> : null}
      </View>
      {tag ? <Pill label={tag.label} tone={tag.tone} height={24} /> : null}
    </Pressable>
  );
}

/* Tonight's stay: its name, checking in and what is to pay; Maps, and the name big enough to show a driver. */
function Tonight({ d, jp }: { d: D; jp: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [big, setBig] = useState(false);
  const stay = d.stay!;
  const name = stay.title.replace(/^Stay · /, '');
  const town = d.there;
  const local = jp && town?.data.localName ? town.data.localName : null;
  const m = moneyOf(stay);
  const arrives = !!stay.data.startAt && isoOf(stay.data.startAt) === d.today;
  const checkIn = arrives && stay.data.checkIn ? `check in from ${stay.data.checkIn.replace(/^from\s+/i, '')}` : null;
  const pay = m.toPay > 0.5 ? `${money(m.toPay, m.currency)} still to pay${/\bcash\b/i.test(stay.data.payHow ?? '') ? ', in cash' : ''}` : null;
  const maps = stay.data.mapUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name} ${town?.title ?? ''}`.trim())}`;
  const copy = () => void Clipboard.setStringAsync([name, [local, town?.title].filter(Boolean).join(' '), stay.data.access].filter(Boolean).join('\n')).then(() => toast.show({ message: 'Copied for the driver', icon: 'check' }));
  const btn = { flexGrow: 1, flexShrink: 1, flexBasis: 0, height: 46, borderRadius: 999, alignItems: 'center' as const, justifyContent: 'center' as const };
  return (
    <Anim k="jr" delay={290} style={[card(C.tile, 28), { gap: 14 }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Open ${name}`} onPress={() => router.push(tripRoutes.stay(stay.id))} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: C.mid, fontSize: 13, lineHeight: 17, fontFamily: `${J}600SemiBold` }}>Tonight</Text>
          <Text numberOfLines={2} style={{ color: C.white, fontSize: 17, lineHeight: 23, letterSpacing: -0.2, fontFamily: `${J}700Bold` }}>{name}</Text>
          {checkIn ? <Text numberOfLines={2} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: `${J}500Medium` }}>{checkIn}</Text> : null}
          {pay ? <Text style={{ color: C.amber, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: `${J}600SemiBold` }}>{pay}</Text> : null}
        </View>
        <Ico d={P.chevR} size={16} color={C.low} />
      </Pressable>
      {big ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Copy for the driver" onPress={copy} style={{ gap: 6, padding: 16, backgroundColor: C.white, borderRadius: 20 }}>
          <Text style={{ color: C.ink, fontSize: 28, lineHeight: 34, fontFamily: `${J}800ExtraBold` }}>{name}</Text>
          {local ? <Text style={{ color: C.ink, fontSize: 24, lineHeight: 32, fontFamily: JP_SANS, fontWeight: '700' }}>{local}</Text> : null}
          {stay.data.access ? <Text style={{ color: 'rgba(11,11,13,0.7)', fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{stay.data.access}</Text> : null}
          <Text style={{ color: 'rgba(11,11,13,0.62)', fontSize: 13, lineHeight: 18, fontFamily: `${J}500Medium` }}>Tap to copy</Text>
        </Pressable>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(maps)} style={({ pressed }) => ({ ...btn, backgroundColor: C.raised, opacity: pressed ? 0.8 : 1 })}>
          <Text style={{ color: C.white, fontSize: 14, fontFamily: `${J}600SemiBold` }}>Open in Maps</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: big }} onPress={() => setBig((x) => !x)} style={({ pressed }) => ({ ...btn, backgroundColor: big ? C.white : C.raised, opacity: pressed ? 0.8 : 1 })}>
          <Text style={{ color: big ? C.ink : C.white, fontSize: 14, fontFamily: `${J}600SemiBold` }}>{big ? 'Hide' : 'Show a driver'}</Text>
        </Pressable>
      </View>
    </Anim>
  );
}

/* ------------------------------------------------------------------ */
/* Money, first                                                        */
/* ------------------------------------------------------------------ */

/* What is left for today against your budget for the day; what you spent when there is none. */
function SpentToday({ d }: { d: D }) {
  const router = useRouter();
  const show = useShow(d.t);
  const spent = d.money?.spent ?? 0;
  const budget = d.money?.budget ?? null;
  const left = budget != null ? budget - spent : null;
  const over = left != null && left < -0.5;
  const need = d.cash.items[0];
  return (
    <Anim k="jr" delay={110} style={{ gap: 10, paddingHorizontal: 4, paddingTop: 12, paddingBottom: 8 }}>
      <Pressable accessibilityRole="button" accessibilityHint="Shows today’s spends" onPress={() => router.push(tripRoutes.spends(d.t.id, { day: d.today, who: 'me' }))} style={{ gap: 2 }}>
        <Text style={{ color: C.mid, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{left == null ? 'You spent today' : over ? 'Over for today' : 'Left for today'}</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: over ? C.coral : C.white, fontSize: 56, lineHeight: 64, letterSpacing: -2, fontVariant: ['tabular-nums'], fontFamily: `${J}800ExtraBold` }}>{show(left == null ? spent : Math.abs(left))}</Text>
        {budget != null ? <Text style={{ color: C.mid, fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], fontFamily: `${J}500Medium` }}>{`You spent ${show(spent)} of ${show(budget)}`}</Text> : null}
      </Pressable>
      {need ? (
        <Text style={{ color: C.amber, fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'], fontFamily: `${J}600SemiBold` }}>
          {`Have ${money(d.cash.amount, d.cash.currency)} in cash by ${dLabel(d.cash.items.length === 1 ? need.day : d.cash.by!)}: ${d.cash.items.length === 1 ? `${need.title} takes` : `${d.cash.items.length} stays take`} cash only.`}
        </Text>
      ) : null}
    </Anim>
  );
}

/* Who owes whom, yours only: a row a person, tapped to record the payback. */
function Owed({ d }: { d: D }) {
  const router = useRouter();
  const show = useShow(d.t);
  const names = useNames(d.t);
  if (!d.shared) return null;
  const parties = tripParties(d.t);
  if (!d.debts.length) return <Text style={{ paddingHorizontal: 4, color: C.mid, fontSize: 14, lineHeight: 20, fontFamily: `${J}500Medium` }}>Nobody owes you, and you owe nobody.</Text>;
  return (
    <Anim k="jr" delay={230} style={[card(C.tile, 24), { paddingVertical: 4 }]}>
      {d.debts.map((x, i) => {
        const owe = x.from === 'me';
        const other = owe ? x.to : x.from;
        const name = names[other] ?? 'Someone';
        return (
          <Pressable key={`${x.from}${x.to}`} accessibilityRole="button" accessibilityHint="Opens the payback" onPress={() => router.push(tripRoutes.payback(d.t.id, x.from, x.to, x.amount))} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, borderTopWidth: i ? 1 : 0, borderTopColor: C.line, opacity: pressed ? 0.75 : 1 })}>
            <Face name={name} color={faceColor(parties, other)} size={34} font={13} />
            <Text numberOfLines={1} style={{ flexGrow: 1, flexShrink: 1, color: C.white, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{owe ? `You owe ${name}` : `${name} owes you`}</Text>
            <Text style={{ flexShrink: 0, color: owe ? C.coral : '#5FD08A', fontSize: 18, fontVariant: ['tabular-nums'], fontFamily: `${J}800ExtraBold` }}>{show(x.amount)}</Text>
          </Pressable>
        );
      })}
    </Anim>
  );
}

/* The latest spends: who paid, the whole amount and your part. */
function Latest({ d }: { d: D }) {
  const router = useRouter();
  const show = useShow(d.t);
  const names = useNames(d.t);
  const sw = useSw(d.t.id);
  const sub = (x: SpendRow) => {
    const by = Object.keys(x.paid).map((p) => (p === 'me' ? 'You' : names[p] ?? 'Someone'));
    return [x.date === d.today ? 'Today' : dayMonth(x.date), by.length ? `${by.join(' and ')} paid` : null].filter(Boolean).join(' · ');
  };
  return (
    <Anim k="jr" delay={290} style={[card(C.tile, 24), { gap: 4 }]}>
      <CardHead title="Latest spends" right={<Pill label="All" tone="grey" height={34} onPress={() => router.push(tripRoutes.spends(d.t.id))} />} />
      {d.spends.map((x) => {
        const mine = (x.share.me ?? 0) + (x.owe.me ?? 0);
        const whole = x.inr + x.toPay;
        return (
          <Pressable key={x.id} accessibilityRole="button" accessibilityLabel={`${x.title}, ${show(whole)}`} onPress={() => router.push(tripRoutes.bill(x.id))} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, opacity: pressed ? 0.75 : 1 })}>
            <View accessibilityLabel={catLabel(x.cat)} style={{ width: 34, height: 34, flexShrink: 0, borderRadius: 17, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' }}>
              <Ic n={CAT_ICON[x.cat] ?? 'file'} size={16} color={CAT_COLOR[x.cat] ?? CAT_COLOR.other} />
            </View>
            <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{x.title}</Text>
              <Text numberOfLines={1} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: `${J}500Medium` }}>{sub(x)}</Text>
              {sw.at[x.id]?.k !== 'sent' ? <SwMark s={sw.at[x.id]} when={sw.when} /> : null}
            </View>
            <View style={{ flexShrink: 0, alignItems: 'flex-end' }}>
              <Text style={{ color: C.white, fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], fontFamily: `${J}700Bold` }}>{show(whole)}</Text>
              {d.shared ? <Text style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: `${J}500Medium` }}>{mine < 0.5 ? 'not yours' : mine > whole - 0.5 ? 'all yours' : `yours ${show(mine)}`}</Text> : null}
            </View>
          </Pressable>
        );
      })}
      {!d.spends.length ? <Text style={{ paddingVertical: 8, color: C.mid, fontSize: 14, lineHeight: 20, fontFamily: `${J}500Medium` }}>Nothing logged yet. What you log shows here.</Text> : null}
    </Anim>
  );
}
