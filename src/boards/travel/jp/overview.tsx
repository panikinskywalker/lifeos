import React, { useState } from 'react';
import { Pressable, Text, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { useRouter } from 'expo-router';
import type { ObjectRecord } from '@core/domain/types';
import type { LifeOSContext } from '@core/registry/context';
import { useLive } from '@ui/hooks';
import { useToast } from '@ui/kit';
import { toggleTask, type TaskData } from '@modules/projects';
import {
  beforeYouFly, checklistOf, durationWords, eventsOf, isDone, isoOf, kanjiNumber, lineMark, nightsOf, projectedOf, stopsLineOf, tripBalances, tripBills, tripLedger, tripStays, wayThere, weatherOfStops,
  type LineStop, type Sky, type StopsLine, type ToDoRow, type TripData, type WayThere,
} from '@modules/travel';
import { Anim, bgImage, JP_SANS, JP_SERIF, MONO, Wave } from './kit';
import { C, DotMatrix, Faces, goTrip, isJapan, money, scriptName, TripHeader, TripScreen, tripRoutes, useShow } from './shell';

/**
 * The trip page before the trip (remade 26 Dec): each fact shows once. The
 * hero with the countdown, your ticket, one list of what to do before you fly
 * (ticked here), the route stop by stop, and the money.
 */

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const mon = (iso: string) => MONTHS[Number(iso.slice(5, 7)) - 1] ?? '';
/** "17 DEC" */
const dMon = (iso: string) => `${Number(iso.slice(8, 10))} ${mon(iso)}`;
/** "DEC 17" */
const monD = (iso: string) => `${mon(iso)} ${iso.slice(8, 10)}`;
const noon = (day: string) => new Date(`${day}T12:00:00`).getTime();
const daysBetween = (a: string, b: string) => Math.round((noon(b) - noon(a)) / 86_400_000);
const STOP_HEX: Record<string, string> = { green: '#5FD08A', teal: '#4CC9D4', indigo: '#8C9DFF', persimmon: '#FF9A4D', wood: '#C99A6E', plum: '#E08BC8', crimson: '#FF6B7A', gold: '#F2C94C', sky: '#6CC6FF', slate: '#9FB0C8' };
const ORDER_HEX = ['#5FD08A', '#4CC9D4', '#8C9DFF', '#FF9A4D', '#C99A6E', '#E08BC8', '#9FB0C8', '#FF6B7A', '#6CC6FF', '#F2C94C'];
const hexOf = (color: string | null | undefined, i: number) => (color && (STOP_HEX[color] ?? (color.startsWith('#') ? color : null))) || ORDER_HEX[i % ORDER_HEX.length]!;
const CORAL = '#FF5C47';
const AMBER = '#FFB547';
const J = 'PlusJakartaSans_';

function Ico({ d, size = 16, color = C.white, width = 2, children }: { d?: string[]; size?: number; color?: string; width?: number; children?: React.ReactNode }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
      {d?.map((x) => <Path key={x} d={x} />)}
      {children}
    </Svg>
  );
}

const PLANE = 'M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z';

const CAL = ['M8 2v4', 'M16 2v4', 'M3 10h18'];

const Chevron = ({ color = C.mid, size = 13 }: { color?: string; size?: number }) => <Ico size={size} color={color} d={['m9 18 6-6-6-6']} />;

function SkyIcon({ sky }: { sky: Sky }) {
  if (sky === 'snow') return <Ico size={18} color="#9AD0FF" d={['M2 12h20', 'M12 2v20', 'm20 16-4-4 4-4', 'm4 8 4 4-4 4', 'm16 4-4 4-4-4', 'm8 20 4-4 4 4']} />;
  if (sky === 'cloud') return <Ico size={18} color="#C9CCD6" d={['M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z']} />;
  if (sky === 'rain') return <Ico size={18} color="#6CC6FF" d={['M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242', 'M16 14v6', 'M8 14v6', 'M12 16v6']} />;
  return (
    <Ico size={18} color="#F2C94C" d={['M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41']}>
      <Circle cx={12} cy={12} r={4} />
    </Ico>
  );
}

/** A pill button in a section head ("All 22 notes", "Show more"). */
function Pill({ label, chevron, onPress, h = 28 }: { label: string; chevron?: boolean; onPress?: () => void; h?: number }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: 5, height: h, paddingHorizontal: 11, backgroundColor: C.raised, borderRadius: 999, opacity: pressed ? 0.8 : 1 })}>
      {chevron ? <Chevron /> : null}
      <Text numberOfLines={1} style={{ color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: `${J}600SemiBold` }}>{label}</Text>
    </Pressable>
  );
}

/** The artboard's section head: 17 px title, 13 px line, something on the right. */
function SecHead({ title, sub, right }: { title: string; sub?: string | null; right?: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 0 }}>
      <View style={{ flexGrow: 1, flexShrink: 1, gap: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: C.white, fontSize: 17, lineHeight: 22, letterSpacing: -0.2, fontFamily: `${J}600SemiBold` }}>{title}</Text>
        {sub ? <Text numberOfLines={1} style={{ color: C.mid, fontSize: 13, lineHeight: 17, fontFamily: `${J}500Medium` }}>{sub}</Text> : null}
      </View>
      {right}
    </View>
  );
}

const Mono = ({ children, color = C.mid, size = 10, spacing = 0.9, align }: { children: React.ReactNode; color?: string; size?: number; spacing?: number; align?: 'right' | 'left' }) => (
  <Text numberOfLines={1} style={{ color, fontSize: size, letterSpacing: spacing, fontFamily: MONO, fontVariant: ['tabular-nums'], textAlign: align }}>{children}</Text>
);

/** A width measured once laid out (for the SVGs that are drawn to it). */
function useWidth(initial: number): [number, (e: LayoutChangeEvent) => void] {
  const [w, setW] = useState(initial);
  return [w, (e) => {
    const x = Math.round(e.nativeEvent.layout.width);
    if (x > 0 && Math.abs(x - w) > 1) setW(x);
  }];
}

function Hero({ trip, japan, d, toFly, onDays, onPreview }: { trip: ObjectRecord<TripData>; japan: boolean; d: Data; toFly: number | null; onDays: () => void; onPreview: () => void }) {
  const script = scriptName(trip);
  const first = d.line.stops[0];
  const last = d.line.stops[d.line.stops.length - 1];
  const route = [d.way?.fromCity, [first?.title, last && last.stopId !== first?.stopId ? last.title : null].filter(Boolean).join(' · ')].filter(Boolean).join(' ⇄ ').toUpperCase();
  const s = trip.data.startDate;
  const e = trip.data.endDate;
  const count = toFly == null ? null : toFly <= 0 ? 'TODAY' : `${toFly} ${toFly === 1 ? 'DAY' : 'DAYS'}`;
  // The board's gap is unlit dots, not nothing (a no-break space has no glyph, so it is drawn dim).
  const board = count?.replace(/ /g, '\u00A0') ?? null;
  const way = d.way;
  const flyLine = way ? ['until you fly', way.flightNos[0], `${[way.fromCity, way.from.terminal].filter(Boolean).join(' ')}, ${way.departs}`].filter(Boolean).join(' · ') : s ? `until you go · ${dMonTitle(s)}` : 'add dates to start the countdown';
  return (
    <Anim k="jr" delay={170} style={{ minWidth: 0 }}>
      <View style={[bgImage('linear-gradient(170deg,#24306A 0%,#141A3C 50%,#0D0F1E 100%)'), { padding: 20, paddingBottom: 60, borderRadius: 32, overflow: 'hidden', backgroundColor: '#141A3C' }]}>
        <View pointerEvents="none" style={[bgImage('radial-gradient(closest-side, rgba(232,85,58,0.55), rgba(232,85,58,0.18) 60%, rgba(232,85,58,0) 100%)'), { position: 'absolute', width: 220, height: 220, top: -30, right: -40, borderRadius: 110 }]} />
        {japan ? (
          <View pointerEvents="none" style={{ position: 'absolute', height: 60, left: 0, right: 0, bottom: 0 }}>
            <Wave />
          </View>
        ) : null}
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: 'rgba(255,255,255,0.7)', fontSize: 10, letterSpacing: 2, fontFamily: MONO }}>{route || (trip.data.destination ?? trip.title).toUpperCase()}</Text>
            <Faces names={['You', ...d.people.map((p) => p.name)]} size={26} ring="#151B38" />
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', gap: 8, marginTop: 14 }}>
            <View style={{ flexShrink: 1, minWidth: 0 }}>
              {script ? (
                <Text style={{ color: C.white, fontSize: 88, lineHeight: 88, letterSpacing: 4, fontFamily: JP_SERIF, fontWeight: '800' }}>{script}</Text>
              ) : (
                <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: C.white, fontSize: 56, lineHeight: 64, letterSpacing: -1.5, fontFamily: `${J}800ExtraBold` }}>{trip.data.destination || trip.title}</Text>
              )}
              {s ? <Text style={{ marginTop: 8, color: C.white, fontSize: 12, letterSpacing: 6, fontFamily: MONO }}>{`${monD(s)}${e ? ` – ${monD(e)}` : ''}`}</Text> : null}
            </View>
            {d.line.nights ? <NightsStamp nights={d.line.nights} rooms={d.line.rooms} japan={japan} /> : null}
          </View>
          <View style={{ gap: 8, marginTop: 18 }}>
            {count && board ? <DotMatrix text={board} pitch={5} label={`${count} until you fly`} /> : null}
            <Text numberOfLines={1} style={{ color: 'rgba(255,255,255,0.72)', fontSize: 13, fontFamily: `${J}600SemiBold` }}>{flyLine}</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 16, zIndex: 1 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Day by day" onPress={onDays} style={({ pressed }) => ({ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', flexGrow: 120, flexShrink: 1, flexBasis: 0, gap: 7, height: 48, minWidth: 0, paddingHorizontal: 8, backgroundColor: C.lime, borderRadius: 999, transform: [{ scale: pressed ? 0.97 : 1 }] })}>
              <Ico size={17} color={C.ink} d={CAL}>
                <Rect width={18} height={18} x={3} y={4} rx={2} />
              </Ico>
              <Text numberOfLines={1} style={{ color: C.ink, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>Day by day</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Preview view-only" onPress={onPreview} style={({ pressed }) => ({ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', flexGrow: 190, flexShrink: 1, flexBasis: 0, gap: 7, height: 48, minWidth: 0, paddingHorizontal: 8, backgroundColor: 'rgba(22,22,26,0.5)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', borderRadius: 999, transform: [{ scale: pressed ? 0.97 : 1 }] })}>
              <Ico size={17} color={C.lime} d={['M20 21a8 8 0 0 0-16 0']}>
                <Circle cx={12} cy={8} r={4} />
              </Ico>
              <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>Preview view-only</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Anim>
  );
}

/** NIGHTS 20 十室: the vermilion hanko pressed in (Japan); a plain disc elsewhere. */
function NightsStamp({ nights, rooms, japan }: { nights: number; rooms: number; japan: boolean }) {
  const inner = (
    <>
      <Text style={{ color: '#FBF3E6', fontSize: 9, letterSpacing: 2, fontFamily: MONO }}>NIGHTS</Text>
      <Text style={{ color: '#FBF3E6', fontSize: 32, lineHeight: 34, letterSpacing: -1, fontFamily: `${J}800ExtraBold`, fontVariant: ['tabular-nums'] }}>{nights}</Text>
      {rooms ? <Text style={{ color: '#FBF3E6', fontSize: 12, lineHeight: 14, letterSpacing: japan ? 4 : 1, fontFamily: japan ? JP_SERIF : MONO, fontWeight: japan ? '800' : undefined }}>{japan ? `${kanjiNumber(rooms)}室` : `${rooms} STAYS`}</Text> : null}
    </>
  );
  if (!japan) return <View style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: C.vermilion, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{inner}</View>;
  return (
    <Anim k="jstamp" style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: C.vermilion, alignItems: 'center', justifyContent: 'center', flexShrink: 0, boxShadow: 'inset 0 0 0 4px #E8553A, inset 0 0 0 6px rgba(251,243,230,0.7)', transform: [{ rotate: '-8deg' }] }}>
      {inner}
    </Anim>
  );
}

function Ticket({ way, onPress }: { way: NonNullable<ReturnType<typeof wayThere>>; onPress: () => void }) {
  const day = isoOf(way.departAt);
  const [w, onLayout] = useWidth(120);
  const mid = [way.minutes != null ? durationWords(way.minutes) : null, way.via.length ? `VIA ${way.via.join(', ').toUpperCase()}` : 'NON-STOP'].filter(Boolean).join(' · ');
  return (
    <Anim k="jr" delay={230} style={{ minWidth: 0 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Flight ${way.from.code ?? way.fromCity} to ${way.to.code ?? way.toCity}`} onPress={onPress} style={({ pressed }) => [bgImage('linear-gradient(135deg,#3A3060 0%,#24203C 60%,#1A1A1E 100%)'), { gap: 12, padding: 16, borderRadius: 26, backgroundColor: '#24203C', opacity: pressed ? 0.92 : 1 }]}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
          <Mono spacing={0.6}>{`DEPART ${way.departs}${way.fromZone ? ` ${way.fromZone}` : ''}`}</Mono>
          {way.lands ? <Mono spacing={0.6}>{`ARRIVE ${way.lands}${way.toZone ? ` ${way.toZone}` : ''}`}</Mono> : null}
        </View>
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <View style={{ flexShrink: 0 }}>
            <Text style={{ color: C.white, fontSize: 30, lineHeight: 32, letterSpacing: 0.5, fontFamily: `${J}800ExtraBold` }}>{way.from.code ?? way.fromCity.slice(0, 3).toUpperCase()}</Text>
            <Mono>{way.fromCity.toUpperCase()}</Mono>
          </View>
          <View style={{ alignItems: 'center', gap: 4, flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }}>
            <View onLayout={onLayout} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, width: '100%' }}>
              <Svg width={Math.max(0, (w - 30) / 2)} height={4}>
                <Line x1={1} y1={2} x2={Math.max(0, (w - 30) / 2) - 1} y2={2} stroke="rgba(245,245,247,0.3)" strokeWidth={2} strokeDasharray="0.1 5" strokeLinecap="round" />
              </Svg>
              <Ico size={18} color={C.white} d={[PLANE]} />
              <Svg width={Math.max(0, (w - 30) / 2)} height={4}>
                <Line x1={1} y1={2} x2={Math.max(0, (w - 30) / 2) - 1} y2={2} stroke="rgba(245,245,247,0.3)" strokeWidth={2} strokeDasharray="0.1 5" strokeLinecap="round" />
              </Svg>
            </View>
            <Mono>{mid}</Mono>
          </View>
          <View style={{ flexShrink: 0, alignItems: 'flex-end' }}>
            <Text style={{ color: C.white, fontSize: 30, lineHeight: 32, letterSpacing: 0.5, textAlign: 'right', fontFamily: `${J}800ExtraBold` }}>{way.to.code ?? way.toCity.slice(0, 3).toUpperCase()}</Text>
            <Mono align="right">{way.toCity.toUpperCase()}</Mono>
          </View>
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
          <Mono color={C.lime} spacing={1}>{dMon(day)}</Mono>
          <Mono color={C.white} spacing={0.6}>{[way.flightNos[0], way.from.terminal].filter(Boolean).join(' · ')}</Mono>
        </View>
      </Pressable>
    </Anim>
  );
}

/** "18 Dec" */
const dMonTitle = (iso: string) => `${Number(iso.slice(8, 10))} ${mon(iso).charAt(0)}${mon(iso).slice(1).toLowerCase()}`;

/* ------------------------------------------------------------------ */
/* The page                                                            */
/* ------------------------------------------------------------------ */

type Props = { trip: ObjectRecord<TripData>; ctx: LifeOSContext };
type Data = { line: StopsLine; way: WayThere | null; people: Array<{ id: string; name: string }> };

export function OverviewPage({ trip, ctx }: Props) {
  const router = useRouter();
  const d = useLive(
    (os) => {
      const t = os.records.get<TripData>(trip.id) ?? trip;
      const now = Date.now();
      const line = stopsLineOf(os, t, nightsOf(os, t));
      const people = (t.data.personIds ?? []).map((id) => ({ id, name: os.records.get(id)?.title ?? 'Someone' }));
      const ledger = tripLedger(os, t, now);
      const mine = tripBalances(os, t).debts.filter((x) => x.from === 'me' || x.to === 'me').sort((a, b) => b.amount - a.amount);
      const list = checklistOf(os, t.id);
      const stays = tripStays(os, t.id);
      const weather = new Map(weatherOfStops(line, t).map((w) => [w.stop.stopId, w.normals]));
      const events = eventsOf(os, t);
      return {
        t,
        today: isoOf(now),
        line,
        way: wayThere(os, t),
        people,
        todo: beforeYouFly(os, t, now),
        done: list.filter(isDone).length,
        total: list.length,
        stayIds: new Set(stays.map((e) => e.id)),
        route: line.stops.map((s, i) => ({
          s,
          color: hexOf(s.color, i),
          stays: s.from ? stays.filter((e) => e.data.stopId === s.stopId && isoOf(e.data.startAt!) >= s.from! && daysBetween(s.from!, isoOf(e.data.startAt!)) < Math.max(1, s.nights)).map((e) => e.title.replace(/^Stay · /, '')) : [],
          normals: weather.get(s.stopId) ?? null,
          event: events.find((e) => e.data.stopId === s.stopId)?.title ?? null,
        })),
        mine: projectedOf(ledger, 'me'),
        hasMoney: !!t.data.budget || ledger.length > 0,
        debt: mine[0] ? { owe: mine[0].from === 'me', other: mine[0].from === 'me' ? mine[0].to : mine[0].from, amount: mine[0].amount, more: mine.length - 1 } : null,
        hasBills: tripBills(os, t.id).length > 0,
      };
    },
    [trip.id, trip.version],
  );
  const t = d.t;
  // A section of this trip shows in place (real tabs); anything else opens on top.
  const go = (r: never) => goTrip(router, r);
  const fly = d.way ? isoOf(d.way.departAt) : t.data.startDate ?? null;
  const toFly = fly ? daysBetween(d.today, fly) : null;
  const dates = t.data.startDate ? `${dMon(t.data.startDate)}${t.data.endDate ? ` – ${dMon(t.data.endDate)}` : ''}` : 'NO DATES YET';
  const japan = isJapan(t);
  const openRow = (r: ToDoRow) => go(r.kind === 'task' || r.kind === 'note' ? (`/entity/task/${r.id}` as never) : d.stayIds.has(r.id) ? tripRoutes.stay(r.id) : tripRoutes.booking(r.id));
  return (
    <TripScreen tripId={t.id} active="overview">
      <TripHeader trip={t} label={dates} />
      <Hero trip={t} japan={japan} d={d} toFly={toFly} onDays={() => go(tripRoutes.plan(t.id, 'days'))} onPreview={() => go(tripRoutes.viewOnly(t.id))} />
      {d.way ? <Ticket way={d.way} onPress={() => go(tripRoutes.booking(d.way!.eventId))} /> : null}
      <ToDo rows={d.todo} done={d.done} total={d.total} today={d.today} ctx={ctx} onOpen={openRow} onAll={() => go(tripRoutes.prep(t.id))} />
      {d.route.length ? <RouteCard route={d.route} line={d.line} japan={japan} onStop={(id) => go(tripRoutes.stop(id))} onMap={() => go(tripRoutes.plan(t.id, 'map'))} /> : null}
      {d.hasMoney || d.people.length ? <MoneyCard trip={t} d={d} onBudget={() => go(tripRoutes.money(t.id, 'budget'))} onSettle={() => go(tripRoutes.money(t.id, 'settle'))} /> : null}
    </TripScreen>
  );
}

const cardStyle = { padding: 16, backgroundColor: C.tile, borderRadius: 28, minWidth: 0 } as const;

/* ------------------------------------------------------------------ */
/* To do before you fly                                                */
/* ------------------------------------------------------------------ */

function ToDo({ rows, done, total, today, ctx, onOpen, onAll }: { rows: ToDoRow[]; done: number; total: number; today: string; ctx: LifeOSContext; onOpen: (r: ToDoRow) => void; onAll: () => void }) {
  const toast = useToast();
  const [more, setMore] = useState(false);
  const shown = more ? rows : rows.slice(0, 5);
  const tick = (r: ToDoRow) => {
    const rec = ctx.records.get<TaskData>(r.id);
    if (!rec) return;
    const was = rec.status;
    toggleTask(ctx, rec as ObjectRecord<TaskData>);
    toast.show({ message: `${r.title} done`, icon: 'check', undo: () => void ctx.records.update(r.id, { status: was ?? 'todo', data: { completedAt: undefined } }, 'user') });
  };
  const when = (r: ToDoRow) => (r.late ? 'Overdue' : !r.day ? null : r.day === today ? 'Today' : dMonTitle(r.day));
  return (
    <Anim k="jr" delay={290} style={{ ...cardStyle, gap: 4 }}>
      <SecHead title="Before you fly" sub={rows.length ? (total ? `${done} of ${total} on the checklist done` : null) : 'nothing waiting on you'} right={<Pill label="Checklist" h={34} onPress={onAll} />} />
      {shown.map((r) => {
        const w = when(r);
        const hot = r.critical || r.late;
        return (
          <View key={`${r.kind}${r.id}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 4, marginLeft: -10 }}>
            {r.kind === 'task' || r.kind === 'note' ? (
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: false }} accessibilityLabel={r.title} onPress={() => tick(r)} style={{ width: 44, height: 48, alignItems: 'center', justifyContent: 'center' }}>
                <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: hot ? CORAL : C.mid }} />
              </Pressable>
            ) : (
              <View style={{ width: 44, height: 48, alignItems: 'center', justifyContent: 'center' }}>
                <Ico size={18} color={C.mid} d={CAL}><Rect width={18} height={18} x={3} y={4} rx={2} /></Ico>
              </View>
            )}
            <Pressable accessibilityRole="button" onPress={() => onOpen(r)} style={({ pressed }) => ({ flexGrow: 1, flexShrink: 1, minWidth: 0, minHeight: 48, justifyContent: 'center', paddingVertical: 8, opacity: pressed ? 0.75 : 1 })}>
              <Text numberOfLines={2} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{r.title}</Text>
              {r.sub || r.amount ? <Text numberOfLines={2} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: `${J}400Regular` }}>{[r.amount ? money(r.amount.value, r.amount.currency) : null, r.sub].filter(Boolean).join(' ')}</Text> : null}
            </Pressable>
            {w ? <Text style={{ flexShrink: 0, paddingTop: 9, color: hot ? CORAL : C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: `${J}600SemiBold` }}>{w}</Text> : null}
          </View>
        );
      })}
      {rows.length > 5 ? (
        <Pressable accessibilityRole="button" onPress={() => setMore(!more)} style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: C.lime, fontSize: 14, fontFamily: `${J}600SemiBold` }}>{more ? 'Show fewer' : `Show ${rows.length - 5} more`}</Text>
        </Pressable>
      ) : null}
    </Anim>
  );
}

/* ------------------------------------------------------------------ */
/* The route: every stop once, with its dates, stay and weather        */
/* ------------------------------------------------------------------ */

type RouteRow = { s: LineStop; color: string; stays: string[]; normals: { hi: number; lo: number; sky: Sky } | null; event: string | null };

function RouteCard({ route, line, japan, onStop, onMap }: { route: RouteRow[]; line: StopsLine; japan: boolean; onStop: (id: string) => void; onMap: () => void }) {
  const minus = (n: number) => `${n < 0 ? '−' : ''}${Math.abs(n)}°`;
  return (
    <Anim k="jr" delay={350} style={{ ...cardStyle, gap: 8 }}>
      <SecHead title="The route" sub={`${route.length} ${route.length === 1 ? 'stop' : 'stops'}${line.nights ? `, ${line.nights} ${line.nights === 1 ? 'night' : 'nights'}` : ''}`} right={<Pill label="Map" h={34} onPress={onMap} />} />
      <View>
        {route.map((r, i) => {
          const { s } = r;
          const end = i === route.length - 1;
          const kanji = japan && !!s.localName;
          return (
            <Pressable key={`${s.stopId}${i}`} accessibilityRole="button" accessibilityLabel={`Open ${s.title}`} onPress={() => onStop(s.stopId)} style={({ pressed }) => ({ flexDirection: 'row', gap: 12, opacity: pressed ? 0.75 : 1 })}>
              <View style={{ width: 36, alignItems: 'center' }}>
                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: r.color, alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ color: C.ink, fontSize: 16, fontFamily: kanji ? JP_SANS : `${J}800ExtraBold`, fontWeight: kanji ? '900' : undefined }}>{lineMark(s, japan)}</Text>
                </View>
                {end ? null : <View style={{ flexGrow: 1, width: 3, backgroundColor: r.color, opacity: 0.5 }} />}
              </View>
              <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 1, paddingBottom: end ? 0 : 18 }}>
                <Text numberOfLines={1} style={{ color: C.white, fontSize: 16, lineHeight: 21, fontFamily: `${J}700Bold` }}>{s.title}</Text>
                {s.from ? <Text numberOfLines={1} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: `${J}500Medium` }}>{`${dMonTitle(s.from)}${s.nights ? `, ${s.nights} ${s.nights === 1 ? 'night' : 'nights'}` : ''}`}</Text> : null}
                {r.stays.length ? <Text numberOfLines={2} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: `${J}400Regular` }}>{r.stays.join(', ')}</Text> : s.nights ? <Text style={{ color: AMBER, fontSize: 13, lineHeight: 18, fontFamily: `${J}600SemiBold` }}>No stay booked yet</Text> : null}
                {r.event ? <Text numberOfLines={2} style={{ color: C.lime, fontSize: 13, lineHeight: 18, fontFamily: `${J}500Medium` }}>{r.event}</Text> : null}
              </View>
              {r.normals ? (
                <View accessible accessibilityLabel={`Usually ${r.normals.hi} high, ${r.normals.lo} low`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 21 }}>
                  <SkyIcon sky={r.normals.sky} />
                  <Text style={{ color: C.white, fontSize: 13, fontVariant: ['tabular-nums'], fontFamily: `${J}600SemiBold` }}>{`${minus(r.normals.hi)} / ${minus(r.normals.lo)}`}</Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </Anim>
  );
}

/* ------------------------------------------------------------------ */
/* Money: your budget, and who owes whom                                */
/* ------------------------------------------------------------------ */

function MoneyCard({ trip, d, onBudget, onSettle }: { trip: ObjectRecord<TripData>; d: { mine: { total: number; paid: number }; hasMoney: boolean; people: Array<{ id: string; name: string }>; debt: { owe: boolean; other: string; amount: number; more: number } | null; hasBills: boolean }; onBudget: () => void; onSettle: () => void }) {
  const show = useShow(trip);
  const cap = trip.data.budget ?? null;
  const left = cap == null ? null : cap - d.mine.total;
  const over = left != null && left < -0.5;
  const who = d.debt ? (d.people.find((p) => p.id === d.debt!.other)?.name ?? 'Someone').split(' ')[0] : null;
  const row = (title: string, sub: string, value: string | null, color: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 10, opacity: pressed ? 0.75 : 1 })}>
      <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: `${J}600SemiBold` }}>{title}</Text>
        <Text numberOfLines={2} style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], fontFamily: `${J}400Regular` }}>{sub}</Text>
      </View>
      {value ? <Text style={{ flexShrink: 0, color, fontSize: 20, lineHeight: 26, letterSpacing: -0.4, fontVariant: ['tabular-nums'], fontFamily: `${J}800ExtraBold` }}>{value}</Text> : null}
      <Chevron size={16} color={C.low} />
    </Pressable>
  );
  return (
    <Anim k="jr" delay={410} style={{ ...cardStyle, paddingVertical: 4 }}>
      {d.hasMoney ? row(left == null ? 'Your share' : over ? 'Over your budget' : 'Left in your budget', left == null ? 'paid, booked and estimated' : `${show(d.mine.total)} of ${show(cap!)} paid, booked or estimated`, show(left == null ? d.mine.total : Math.abs(left)), over ? CORAL : C.white, onBudget) : null}
      {d.hasMoney && d.people.length ? <View style={{ height: 1, backgroundColor: C.line }} /> : null}
      {d.people.length
        ? d.debt
          ? row(d.debt.owe ? `You owe ${who}` : `${who} owes you`, d.debt.more ? `and ${d.debt.more} more to settle` : 'tap to settle up', show(d.debt.amount), d.debt.owe ? CORAL : '#5FD08A', onSettle)
          : row('All square', d.hasBills ? 'nobody owes anybody' : 'no shared spends yet', null, C.white, onSettle)
        : null}
    </Anim>
  );
}
