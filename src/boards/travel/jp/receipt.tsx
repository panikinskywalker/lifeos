import React, { useState } from 'react';
import { ActivityIndicator, Image, Pressable, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import type { LifeOSContext } from '@core/registry/context';
import { askWithPhoto } from '@core/brain';
import { photoForClaude, type PickedPhoto } from '@ui/photo';
import { PHOTO_MODEL } from '@core/ai/brainModel';
import type { Party } from '@core/money/split';
import { useToast } from '@ui/kit';
import { persistAttachment } from '@ui/lib/files';
import { makeBill, parseReceipt, receiptQuestion, receiptShares, startCategory, type PaidWith, type ReceiptRead } from '@modules/finance';
import { swQueued } from '@modules/finance/splitwise';
import { checkIc, dropReceipt, icCardFor, icCards, icUsedAfter, keepReceipt, rateFor, saveIcCard, tripParties, waitingReceipts } from '@modules/travel';
import { C, money, tripRoutes, goTrip } from './shell';
import { CategoryChips, DayChips, FormError, HINT, OWN, PaidBy, paidSum, Part, payersOf, SaveButton, SEVERAL } from './form';
import { dayMonth, F, faceColor, Ic, today, useNames, useTrip } from '../money';
import { PaidWithRow, SheetFrame } from './spend';

/**
 * Split a receipt, the same plain form as Log a spend (27 Dec): a photo you take on purpose goes to
 * Claude (askWithPhoto with receiptQuestion), comes back as its lines
 * (parseReceipt), and you tap faces to say who had each; a line nobody tapped
 * is shared by all (receiptShares). Saved to Settle up as one Bill, split
 * exactly, with the lines kept as its notes and the photo as its receipt (a
 * copy in the app's own folder). Who paid starts on you. Shared
 * with a Splitwise group, the photo and the lines go there too. What it prints
 * of the payment (24 Dec) is filled in: the day, how it was paid, which of your
 * IC cards and what that had left, which becomes the card's balance. A photo
 * that couldn't be read (no internet) stays, with Try again, until it is.
 */

const MAX_BASE64 = 4_500_000;
/** A printed day ahead of today, or months back, is a misread. */
const dayOk = (d: string) => {
  const age = (Date.parse(today()) - Date.parse(d)) / 86_400_000;
  return age >= 0 && age < 60;
};

/** The photo in hand; `kept` once it is in the app's own folder, waiting to be read. */
type ReceiptPhoto = PickedPhoto & { kept?: boolean };

export function ReceiptScreen({ ctx, params }: { ctx: LifeOSContext; params: Record<string, string> }) {
  const router = useRouter();
  const toast = useToast();
  const trip = useTrip(params.trip);
  const names = useNames(trip);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [read, setRead] = useState<ReceiptRead | null>(null);
  const [photo, setPhoto] = useState<ReceiptPhoto | null>(() => {
    // One that couldn't be read last time is here, ready to try again.
    const w = waitingReceipts(ctx, params.trip ?? '')[0];
    return w ? { ...w, kept: true } : null;
  });
  const [who, setWho] = useState<string[][]>([]);
  const [payer, setPayer] = useState<Party>('me');
  const [saving, setSaving] = useState(false);
  // Its name (the shop as read, yours to change) and category (20 Dec, Rutvij).
  const [name, setName] = useState('');
  const [picked, setCat] = useState<string | null>(null);
  const suggested = read?.category ?? startCategory(name || read?.shop || '');
  const cat = picked ?? suggested;
  // How it was paid, as printed until you pick; the printed IC balance is kept unless you used the card on a later day.
  const [paidWith, setPaidWith] = useState<PaidWith | undefined>();
  const [ic, setIc] = useState<string | null>(null);
  const [keepBalance, setKeepBalance] = useState<boolean | null>(null);
  const [date, setDate] = useState(today());
  /** What each paid, when several did. */
  const [paid, setPaid] = useState<Record<Party, string>>({});
  const close = () => (router.canGoBack() ? router.back() : trip ? goTrip(router, tripRoutes.money(trip.id, 'settle')) : router.replace(tripRoutes.travel));
  if (!trip) {
    return (
      <View style={{ flex: 1, backgroundColor: C.ink, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: C.mid, fontSize: 15, fontFamily: F.s }}>That trip isn’t here any more.</Text>
      </View>
    );
  }
  const parties = tripParties(trip);
  const n = (p: Party) => names[p] ?? 'Someone';
  const pick = async (camera: boolean) => {
    setError(null);
    try {
      // The photo library needs no permission (Android's photo picker); only the camera asks.
      if (camera) {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) return setError('LifeOS needs the camera for this. Allow it in Android’s settings.');
      }
      const r = camera ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.5, base64: true, exif: false }) : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.5, base64: true, exif: false });
      const a = r.canceled ? null : r.assets[0];
      if (!a) return;
      setRead(null);
      await readPhoto({ uri: a.uri, width: a.width, height: a.height, base64: a.base64, mimeType: a.mimeType });
    } catch (e) {
      setError(`Couldn’t open the camera or your photos (${(e as Error).message?.slice(0, 120) ?? 'unknown'}).`);
    }
  };
  /** Read this photo; one that can't be read yet stays here, and in the app's own folder, to try again. */
  const readPhoto = async (a: ReceiptPhoto) => {
    setError(null);
    setPhoto(a);
    setBusy(true);
    try {
      // A side over Claude's 8,000 px limit is shrunk first (src/ui/photo.ts).
      const image = await photoForClaude(a);
      if (!image) return setError('Couldn’t make that photo small enough to send. Try another.');
      if (image.base64.length > MAX_BASE64) return setError('That photo is too big to send. Take it again a little further back.');
      // Haiku reads receipts, as Money's + does (docs/MODEL.md, Photos and PDFs are read by Haiku).
      const model = (await ctx.device?.brain?.model(PHOTO_MODEL)) ?? null;
      const res = await askWithPhoto(ctx, model, { ...receiptQuestion(parties.map(n)), image: { mediaType: image.mimeType === 'image/png' || image.mimeType === 'image/webp' ? image.mimeType : 'image/jpeg', data: image.base64 } });
      if (!res.ok) {
        if (!a.kept) {
          const uri = await persistAttachment(a.uri, a.mimeType === 'image/png' ? 'receipt.png' : 'receipt.jpg');
          keepReceipt(ctx, { tripId: trip.id, uri, width: a.width, height: a.height });
          setPhoto({ ...a, uri, kept: true });
        }
        const why = res.note === 'no key' || res.note === 'off' ? 'Reading a receipt needs the brain on, with a key (You › Agent).' : res.note === 'over budget' ? 'Over today’s brain budget; try tomorrow or raise it in You › Agent.' : res.error?.includes('network error') ? 'No internet, so it couldn’t be read.' : `Couldn’t read that receipt${res.error ? ` (${res.error.slice(0, 160)})` : ''}.`;
        return setError(`${why} The photo is kept here, even if you leave: tap Try again when you’re ready.`);
      }
      const rr = parseReceipt(res.answer);
      if (!rr) return setError('That doesn’t look like a receipt. Try again, or take another photo.');
      setRead(rr);
      setName(rr.shop ?? '');
      setCat(null);
      setDate(rr.date && dayOk(rr.date) ? rr.date : today());
      setPaidWith(rr.paidWith);
      setIc(rr.paidWith === 'ic' ? icCardFor(ctx, trip, { last4: rr.icLast4, balance: rr.icBalance, amount: rr.total }) : null);
      setKeepBalance(null);
      setWho(rr.items.map(() => []));
      setPaid({});
    } catch (e) {
      setError(`Couldn’t open that photo (${(e as Error).message?.slice(0, 120) ?? 'unknown'}).`);
    } finally {
      setBusy(false);
    }
  };
  const removePhoto = () => {
    if (photo) dropReceipt(ctx, photo.uri);
    setPhoto(null);
    setError(null);
  };
  const tap = (i: number, p: string) => setWho((w) => w.map((x, k) => (k !== i ? x : x.includes(p) ? x.filter((y) => y !== p) : [...x, p])));
  // The bill is the printed total, with tax and service; what is over the items is shared in proportion to what each had.
  const itemsTotal = read ? read.items.reduce((s, i) => s + i.price, 0) : 0;
  const total = read ? read.total : 0;
  const extra = Math.round((total - itemsTotal) * 100) / 100;
  const shares = read ? receiptShares(read.items, who, parties, total) : {};
  // You are the one paying, or one of them: your IC card can be asked for.
  const iPay = payer === 'me' || payer === OWN || (payer === SEVERAL && Number(paid.me) > 0);
  const mine = iPay && paidWith === 'ic';
  const cards = [...icCards(ctx, trip.id), ...(read?.icLast4 && !icCards(ctx, trip.id).some((c) => c.last4 === read.icLast4) ? [{ id: 'new', name: `New card ··${read.icLast4}`, last4: read.icLast4 }] : [])];
  const printed = mine && read?.paidWith === 'ic' && read.currency === (trip.data.localCurrency ?? 'JPY') ? read.icBalance : undefined;
  const keep = keepBalance ?? !(ic && icUsedAfter(ctx, trip, ic, date));
  const save = async () => {
    if (!read || saving) return;
    if (mine && !ic) return setError('Tap which IC card you paid with.');
    if (payer === SEVERAL && Math.abs(paidSum(parties, paid) - total) > 0.009) return setError(`What each person paid must add up to ${money(total, read.currency)}.`);
    setSaving(true);
    // The picker's copy is in a cache Android may clear: the photo is kept in the app's own folder.
    const kept = photo?.kept ? photo.uri : photo ? await persistAttachment(photo.uri, `receipt-${read.shop ?? 'photo'}.${photo.mimeType === 'image/png' ? 'png' : 'jpg'}`) : null;
    const rate = rateFor(trip, read.currency);
    const notes = read.items.map((it, i) => `${it.name}${it.en ? ` (${it.en})` : ''}${it.qty > 1 ? ` ×${it.qty}` : ''} · ${money(it.price, read.currency)} · ${(who[i]?.length ? who[i]! : parties).map(n).join(', ')}`).join('\n');
    const title = name.trim() || read.shop || 'A receipt';
    const undos: Array<() => void> = [];
    let icCard = mine ? ic! : undefined;
    // A card first seen here is added; one without its digits learns them, so the next scan knows it.
    if (icCard && read.paidWith === 'ic' && read.icLast4 && (icCard === 'new' || !cards.find((c) => c.id === icCard)?.last4)) {
      const saved = saveIcCard(ctx, trip.id, { id: icCard === 'new' ? undefined : icCard, last4: read.icLast4 });
      icCard = saved.id;
      undos.push(saved.undo);
    }
    const b = makeBill(ctx, title, { amount: total, currency: read.currency, rate: rate ?? undefined, date, paidWith, icCard, category: cat, split: { payers: payer === OWN ? shares : payer === SEVERAL ? payersOf(parties, paid) : { [payer]: total }, method: 'exact', shares }, tripId: trip.id, groupId: trip.data.groupId, notes, receipt: photo && kept ? { uri: kept, name: title, mime: photo.mimeType ?? (kept.endsWith('.png') ? 'image/png' : 'image/jpeg') } : undefined });
    if (kept) dropReceipt(ctx, kept);
    const check = icCard && printed != null && keep ? checkIc(ctx, trip, printed, Date.now(), icCard) : null;
    if (check) undos.push(check.undo);
    toast.show({ message: `${Object.keys(shares).length} shares saved to Settle up${check && check.gap > 0.5 ? ` · ${money(check.gap, read.currency)} on the card not logged` : ''}${swQueued(ctx, b.id)}`, icon: 'check', undo: () => { ctx.records.delete(b.id, 'user'); undos.reverse().forEach((u) => u()); } });
    close();
  };
  const printedDay = read?.date && dayOk(read.date) ? read.date : null;
  const dayWords = (d: string) => (d === today() ? 'Today' : dayMonth(d)) + (d === printedDay && d !== today() ? ', as printed' : '');
  if (!read) {
    return (
      <SheetFrame trip={trip} title="Scan a receipt" onClose={close}>
        {photo ? <Image source={{ uri: photo.uri }} resizeMode="cover" accessibilityLabel="The receipt’s photo" style={{ height: 220, borderRadius: 20, backgroundColor: C.raised }} /> : null}
        {busy ? (
          <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10, minHeight: 52 }}>
            <ActivityIndicator size="small" color={C.lime} />
            <Text style={{ color: C.white, fontSize: 15, fontFamily: F.s }}>Reading the receipt…</Text>
          </View>
        ) : (
          <>
            <FormError>{error}</FormError>
            {photo ? <SaveButton label="Try again" onPress={() => void readPhoto(photo)} /> : <SaveButton label="Take a photo" onPress={() => void pick(true)} />}
            {photo ? <Quiet label="Take a new photo" onPress={() => void pick(true)} /> : null}
            <Quiet label="Choose from photos" a11y="From your photos" onPress={() => void pick(false)} />
            {photo ? <Quiet label="Remove this photo" onPress={removePhoto} /> : null}
            <Quiet label="Type it in instead" plain onPress={() => router.replace(tripRoutes.spend(trip.id))} />
            <Text style={{ color: C.mid, fontSize: 13, lineHeight: 18, textAlign: 'center', fontFamily: F.r }}>The photo goes to Claude to be read only when you press a button here. When you save, it stays with the spend and goes to the trip’s Splitwise group.</Text>
          </>
        )}
      </SheetFrame>
    );
  }
  return (
    <SheetFrame trip={trip} title="Check the receipt" onClose={close} foot={<><FormError>{error}</FormError><SaveButton disabled={saving} onPress={() => void save()} /></>}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 4 }}>
        {photo ? <Image source={{ uri: photo.uri }} resizeMode="cover" accessibilityLabel="The receipt’s photo" style={{ width: 60, height: 76, borderRadius: 12, backgroundColor: C.raised }} /> : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: C.white, fontSize: 38, lineHeight: 46, letterSpacing: -1.2, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{money(total, read.currency)}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Pick another photo" onPress={() => void pick(false)} hitSlop={8} style={{ alignSelf: 'flex-start', minHeight: 26, justifyContent: 'center' }}>
            <Text style={{ color: C.lime, fontSize: 13, fontFamily: F.s }}>Use another photo</Text>
          </Pressable>
        </View>
      </View>

      <TextInput value={name} onChangeText={setName} placeholder="What was it?" placeholderTextColor={HINT} accessibilityLabel="Name of this receipt" style={{ height: 50, paddingHorizontal: 18, color: C.white, fontSize: 16, fontFamily: F.m, backgroundColor: C.raised, borderRadius: 16 }} />

      {parties.length > 1 ? (
        <View style={{ gap: 6 }}>
          <PaidBy parties={parties} names={names} value={payer} onPick={(p) => { setPayer(p); setError(null); }} paid={paid} onPaid={(p, v) => { setPaid((x) => ({ ...x, [p]: v })); setError(null); }} total={total} cur={read.currency} />
          {payer === OWN ? <Text style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: F.s }}>Each paid for what they had. Nobody owes anyone.</Text> : null}
        </View>
      ) : null}

      <Part label="Paid with">
        <PaidWithRow value={paidWith} card={ic} cards={iPay ? cards : []} onPick={(w, c) => { setPaidWith(w); setIc(c ?? null); setKeepBalance(null); setError(null); }} />
        {mine && !ic ? <Text style={{ color: C.white, fontSize: 13, lineHeight: 18, fontFamily: F.s }}>Paid with an IC card. Tap which one.</Text> : null}
        {mine && ic && printed != null ? (
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: keep }} onPress={() => setKeepBalance(!keep)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40 }}>
            <View style={{ justifyContent: 'center', alignItems: 'center', width: 24, height: 24, backgroundColor: keep ? C.lime : 'transparent', borderWidth: keep ? 0 : 1.5, borderColor: HINT, borderRadius: 12 }}>{keep ? <Ic n="check" size={14} color={C.ink} /> : null}</View>
            <Text style={{ flex: 1, color: C.white, fontSize: 14, lineHeight: 19, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{`Set the card’s balance to ${money(printed, read.currency)}, as printed`}</Text>
          </Pressable>
        ) : null}
      </Part>

      <Part label="Category">
        <CategoryChips value={cat} flights={suggested === 'flights'} onPick={setCat} />
      </Part>

      <Part label="Date">
        <DayChips days={[...new Set([...(printedDay ? [printedDay] : []), today()])]} value={date} label={dayWords} onPick={setDate} />
      </Part>

      <View style={{ gap: 2, paddingTop: 8 }}>
        <Text style={{ color: C.white, fontSize: 17, lineHeight: 22, fontFamily: F.s }}>{parties.length > 1 ? 'Who had what' : 'What was on it'}</Text>
        {parties.length > 1 ? <Text style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: F.m }}>Everyone shares it all. Tap a name’s letter where only some did.</Text> : null}
      </View>
      <View>
        {read.items.map((it, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 58, borderTopWidth: 1, borderTopColor: C.line }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: F.s }}>{`${it.en ?? it.name}${it.qty > 1 ? ` ×${it.qty}` : ''}`}</Text>
              <Text numberOfLines={1} style={{ color: C.mid, fontSize: 13, lineHeight: 17, fontVariant: ['tabular-nums'], fontFamily: F.m }}>{[money(it.price, read.currency), (who[i]?.length ?? 0) > 1 ? `${money(it.price / who[i]!.length, read.currency)} each` : null, it.en ? it.name : null].filter(Boolean).join(' · ')}</Text>
            </View>
            {parties.length > 1 ? (
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {parties.map((p) => {
                  const on = who[i]?.includes(p);
                  return (
                    <Pressable key={p} accessibilityRole="checkbox" accessibilityState={{ checked: !!on }} accessibilityLabel={`${n(p)} had ${it.en ?? it.name}`} onPress={() => tap(i, p)} hitSlop={3} style={{ justifyContent: 'center', alignItems: 'center', width: 36, height: 36, backgroundColor: on ? faceColor(parties, p) : C.raised, borderRadius: 18 }}>
                      <Text style={{ color: on ? C.ink : C.mid, fontSize: 13, fontFamily: F.b }}>{n(p).slice(0, 1).toUpperCase()}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </View>
        ))}
        {Math.abs(extra) >= 1 ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 58, borderTopWidth: 1, borderTopColor: C.line }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ color: C.white, fontSize: 15, lineHeight: 20, fontFamily: F.s }}>{extra > 0 ? 'Tax and service' : 'Discount'}</Text>
              {parties.length > 1 ? <Text numberOfLines={1} style={{ color: C.mid, fontSize: 13, lineHeight: 17, fontFamily: F.m }}>shared by what each had</Text> : null}
            </View>
            <Text style={{ color: C.white, fontSize: 15, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{`${extra > 0 ? '' : '−'}${money(Math.abs(extra), read.currency)}`}</Text>
          </View>
        ) : null}
        {parties.length > 1 ? (
          <Text style={{ paddingTop: 12, color: C.white, fontSize: 14, lineHeight: 20, borderTopWidth: 1, borderTopColor: C.line, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{parties.map((p) => `${n(p)} ${money(shares[p] ?? 0, read.currency)}`).join(' · ')}</Text>
        ) : null}
      </View>
    </SheetFrame>
  );
}

/** A second choice under the main button. */
const Quiet = ({ label, a11y, plain, onPress }: { label: string; a11y?: string; plain?: boolean; onPress: () => void }) => (
  <Pressable accessibilityRole="button" accessibilityLabel={a11y ?? label} onPress={onPress} style={({ pressed }) => ({ justifyContent: 'center', alignItems: 'center', height: plain ? 40 : 48, backgroundColor: plain ? 'transparent' : C.raised, borderRadius: 999, opacity: pressed ? 0.75 : 1 })}>
    <Text style={{ color: plain ? C.lime : C.white, fontSize: 15, fontFamily: F.s }}>{label}</Text>
  </Pressable>
);
