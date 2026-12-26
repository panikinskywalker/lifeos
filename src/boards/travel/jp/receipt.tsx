import React, { useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import type { LifeOSContext } from '@core/registry/context';
import { askWithPhoto } from '@core/brain';
import { photoForClaude, type PickedPhoto } from '@ui/photo';
import { PHOTO_MODEL } from '@core/ai/brainModel';
import type { Party } from '@core/money/split';
import { useToast } from '@ui/kit';
import { persistAttachment } from '@ui/lib/files';
import { BILL_CATEGORIES, makeBill, parseReceipt, receiptQuestion, receiptShares, startCategory, type PaidWith, type ReceiptRead } from '@modules/finance';
import { swQueued } from '@modules/finance/splitwise';
import { checkIc, dropReceipt, icCardFor, icCards, icUsedAfter, keepReceipt, rateFor, saveIcCard, tripParties, waitingReceipts } from '@modules/travel';
import { Anim, JP_SANS } from './kit';
import { C, isJapan, money, tripRoutes, goTrip } from './shell';
import { CAT_ICON, F, Face, faceColor, Ic, Label, today, useNames, useTrip } from '../money';
import { PaidWithRow, SheetFrame } from './spend';

/**
 * Split a receipt, drawn to JP-Receipt: a photo you take on purpose goes to
 * Claude (askWithPhoto with receiptQuestion), comes back as its lines
 * (parseReceipt), and you tap faces to say who had each; a line nobody tapped
 * is shared by all (receiptShares). Saved to Settle up as one Bill, split
 * exactly, with the lines kept as its notes and the photo as its receipt (a
 * copy in the app's own folder). Who paid is a row of faces, you first. Shared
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
  const mine = payer === 'me' && paidWith === 'ic';
  const cards = [...icCards(ctx, trip.id), ...(read?.icLast4 && !icCards(ctx, trip.id).some((c) => c.last4 === read.icLast4) ? [{ id: 'new', name: `New card ··${read.icLast4}`, last4: read.icLast4 }] : [])];
  const printed = mine && read?.paidWith === 'ic' && read.currency === (trip.data.localCurrency ?? 'JPY') ? read.icBalance : undefined;
  const keep = keepBalance ?? !(ic && icUsedAfter(ctx, trip, ic, date));
  const save = async () => {
    if (!read || saving) return;
    if (mine && !ic) return setError('Tap which IC card you paid with.');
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
    const b = makeBill(ctx, title, { amount: total, currency: read.currency, rate: rate ?? undefined, date, paidWith, icCard, category: cat, split: { payers: { [payer]: total }, method: 'exact', shares }, tripId: trip.id, groupId: trip.data.groupId, notes, receipt: photo && kept ? { uri: kept, name: title, mime: photo.mimeType ?? (kept.endsWith('.png') ? 'image/png' : 'image/jpeg') } : undefined });
    if (kept) dropReceipt(ctx, kept);
    const check = icCard && printed != null && keep ? checkIc(ctx, trip, printed, Date.now(), icCard) : null;
    if (check) undos.push(check.undo);
    toast.show({ message: `${Object.keys(shares).length} shares saved to Settle up${check && check.gap > 0.5 ? ` · ${money(check.gap, read.currency)} on the card not logged` : ''}${swQueued(ctx, b.id)}`, icon: 'check', undo: () => { ctx.records.delete(b.id, 'user'); undos.reverse().forEach((u) => u()); } });
    close();
  };
  return (
    <SheetFrame
      trip={trip}
      title="Split a receipt"
      onClose={close}
      right={
        <Pressable accessibilityRole="button" accessibilityLabel={read ? 'Pick another photo' : 'From your photos'} onPress={() => pick(false)} style={{ justifyContent: 'center', alignItems: 'center', width: 40, height: 40, backgroundColor: C.raised, borderRadius: 20 }}>
          <ImageIcon />
        </Pressable>
      }
    >
      <View style={{ height: 150, backgroundColor: '#3A332A', borderRadius: 24, overflow: 'hidden' }}>
        {photo ? (
          <Image source={{ uri: photo.uri }} resizeMode="cover" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.85 }} />
        ) : (
          <View style={{ gap: 6, width: 150, height: 170, top: 16, alignSelf: 'center', padding: 12, position: 'absolute', backgroundColor: '#F6F1E7', borderRadius: 4, boxShadow: '0 10px 24px rgba(0,0,0,0.5)', transform: [{ rotate: '-4deg' }] }}>
            <Text style={{ color: C.ink, fontSize: 11, textAlign: 'center', fontFamily: isJapan(trip) ? JP_SANS : F.x, fontWeight: '900' }}>{isJapan(trip) ? 'レシート' : 'RECEIPT'}</Text>
            {[60, 44, 52, 38, 48, 30].map((w) => (
              <View key={w} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <View style={{ width: `${w}%`, height: 4, marginTop: 3, backgroundColor: 'rgba(11,11,13,0.35)', borderRadius: 2 }} />
                <View style={{ width: '18%', height: 4, marginTop: 3, backgroundColor: 'rgba(11,11,13,0.5)', borderRadius: 2 }} />
              </View>
            ))}
          </View>
        )}
        <View style={{ bottom: 12, left: 12, right: 12, position: 'absolute', flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          {busy ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 30, paddingHorizontal: 11, backgroundColor: 'rgba(11,11,13,0.66)', borderRadius: 999 }}>
              <ActivityIndicator size="small" color={C.lime} />
              <Text style={{ color: C.white, fontSize: 12, fontFamily: F.s }}>Reading the receipt…</Text>
            </View>
          ) : read ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, paddingHorizontal: 11, backgroundColor: 'rgba(11,11,13,0.66)', borderRadius: 999 }}>
              <Ic n="spark" size={13} />
              <Text style={{ color: C.white, fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{`Read ${read.items.length} ${read.items.length === 1 ? 'item' : 'items'} · ${money(total, read.currency)}`}</Text>
            </View>
          ) : (
            <>
              {photo ? (
                <Pressable accessibilityRole="button" onPress={() => void readPhoto(photo)} style={({ pressed }) => ({ justifyContent: 'center', height: 34, paddingHorizontal: 15, backgroundColor: C.lime, borderRadius: 999, opacity: pressed ? 0.85 : 1 })}>
                  <Text style={{ color: C.ink, fontSize: 13, fontFamily: F.b }}>Try again</Text>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" onPress={() => pick(true)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 13, backgroundColor: photo ? 'rgba(11,11,13,0.66)' : C.lime, borderRadius: 999, opacity: pressed ? 0.85 : 1 })}>
                <CameraIcon color={photo ? C.white : C.ink} />
                <Text style={{ color: photo ? C.white : C.ink, fontSize: 13, fontFamily: F.b }}>{photo ? 'New photo' : 'Take a photo'}</Text>
              </Pressable>
              {photo ? (
                <Pressable accessibilityRole="button" onPress={removePhoto} style={({ pressed }) => ({ justifyContent: 'center', height: 34, paddingHorizontal: 13, backgroundColor: 'rgba(11,11,13,0.66)', borderRadius: 999, opacity: pressed ? 0.85 : 1 })}>
                  <Text style={{ color: C.white, fontSize: 13, fontFamily: F.s }}>Remove</Text>
                </Pressable>
              ) : (
              <Pressable accessibilityRole="button" onPress={() => pick(false)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 13, backgroundColor: 'rgba(11,11,13,0.66)', borderRadius: 999, opacity: pressed ? 0.85 : 1 })}>
                <Text style={{ color: C.white, fontSize: 13, fontFamily: F.s }}>From photos</Text>
              </Pressable>
              )}
            </>
          )}
        </View>
      </View>

      {error && !read ? <Text accessibilityLiveRegion="polite" style={{ color: C.coral, fontSize: 14, lineHeight: 19, textAlign: 'center', fontFamily: F.s }}>{error}</Text> : null}
      {!read ? (
        <Text style={{ color: C.mid, fontSize: 13, lineHeight: 18, fontFamily: F.r }}>Take a photo, then tap who had each line. A line nobody taps is shared by everyone. The photo goes to Claude to be read only when you press a button here. When you save, it stays with the spend and goes to the trip’s Splitwise group.</Text>
      ) : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 46, paddingHorizontal: 18, backgroundColor: C.tile, borderWidth: 1, borderColor: C.line, borderRadius: 999 }}>
            <Ic n="file" size={18} color="rgba(245,245,247,0.55)" />
            <TextInput value={name} onChangeText={setName} placeholder="What was it?" placeholderTextColor="rgba(245,245,247,0.55)" accessibilityLabel="Name of this receipt" style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, color: C.white, fontSize: 16, fontFamily: F.m, padding: 0 }} />
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20 }} contentContainerStyle={{ flexDirection: 'row', gap: 6, paddingHorizontal: 20 }}>
            {[...BILL_CATEGORIES].filter((c) => c.value !== 'flights' || suggested === 'flights').sort((a, b) => Number(b.value === suggested) - Number(a.value === suggested)).map((c) => {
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
          <View style={{ gap: 8 }}>
            <Label>PAID BY</Label>
            <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {parties.map((p) => {
                const on = p === payer;
                return (
                  <Pressable key={p} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={`Paid by ${n(p)}`} onPress={() => setPayer(p)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 7, height: 36, paddingLeft: 5, paddingRight: 14, backgroundColor: on ? C.white : C.raised, borderRadius: 999, opacity: pressed ? 0.85 : 1 })}>
                    <Face name={n(p)} color={faceColor(parties, p)} size={26} font={9} />
                    <Text numberOfLines={1} style={{ color: on ? C.ink : C.white, fontSize: 14, lineHeight: 18, fontFamily: F.s }}>{n(p)}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
          <View style={{ gap: 8 }}>
            <Label>PAID WITH</Label>
            <PaidWithRow value={paidWith} card={ic} cards={payer === 'me' ? cards : []} onPick={(w, c) => { setPaidWith(w); setIc(c ?? null); setKeepBalance(null); setError(null); }} />
            {mine && !ic ? <Text style={{ color: C.mid, fontSize: 12, lineHeight: 16, fontFamily: F.s }}>Paid with an IC card. Tap which one.</Text> : null}
            {mine && ic && printed != null ? (
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: keep }} onPress={() => setKeepBalance(!keep)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 }}>
                <View style={{ justifyContent: 'center', alignItems: 'center', width: 22, height: 22, backgroundColor: keep ? C.lime : 'transparent', borderWidth: keep ? 0 : 1.5, borderColor: MUTED, borderRadius: 11 }}>{keep ? <Ic n="check" size={13} color={C.ink} /> : null}</View>
                <Text style={{ flexShrink: 1, color: C.white, fontSize: 13, lineHeight: 17, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{`Set its balance to ${money(printed, read.currency)}, as printed`}</Text>
              </Pressable>
            ) : null}
          </View>
          {read.date && dayOk(read.date) && read.date !== today() ? (
            <View style={{ gap: 8 }}>
              <Label>DAY</Label>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {[read.date, today()].map((d) => (
                  <Pressable key={d} accessibilityRole="button" accessibilityState={{ selected: d === date }} onPress={() => setDate(d)} style={{ justifyContent: 'center', height: 36, paddingHorizontal: 14, backgroundColor: d === date ? C.white : C.raised, borderRadius: 18 }}>
                    <Text style={{ color: d === date ? C.ink : C.white, fontSize: 13, fontFamily: F.s }}>{d === today() ? 'Today' : `${new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, as printed`}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
          <Label>TAP FACES TO SAY WHO HAD EACH</Label>
          <View>
            {read.items.map((it, i) => (
              <Anim key={i} k="jr" delay={i * 50} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, borderTopWidth: 1, borderTopColor: C.line }}>
                <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: C.white, fontSize: 14, fontFamily: F.s }}>{`${it.en ?? it.name}${it.qty > 1 ? ` ×${it.qty}` : ''}`}</Text>
                  <Text numberOfLines={1} style={{ color: C.mid, fontSize: 12, fontVariant: ['tabular-nums'], fontFamily: F.r }}>{[money(it.price, read.currency), (who[i]?.length ?? 0) > 1 ? `${money(it.price / who[i]!.length, read.currency)} each` : null, it.en ? it.name : null].filter(Boolean).join(' · ')}</Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 4 }}>
                  {parties.map((p) => {
                    const on = who[i]?.includes(p);
                    return (
                      <Pressable key={p} accessibilityRole="checkbox" accessibilityState={{ checked: !!on }} accessibilityLabel={`${n(p)} had ${it.en ?? it.name}`} onPress={() => tap(i, p)} hitSlop={2} style={{ justifyContent: 'center', alignItems: 'center', width: 30, height: 30, backgroundColor: on ? faceColor(parties, p) : 'transparent', borderWidth: on ? 0 : 1.5, borderColor: 'rgba(245,245,247,0.25)', borderStyle: 'dashed', borderRadius: 15 }}>
                        <Text style={{ color: on ? C.ink : MUTED, fontSize: 11, fontFamily: F.x }}>{n(p).slice(0, 1).toUpperCase()}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </Anim>
            ))}
            {Math.abs(extra) >= 1 ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, borderTopWidth: 1, borderTopColor: C.line }}>
                <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: C.white, fontSize: 14, fontFamily: F.s }}>{extra > 0 ? 'Tax and service' : 'Discount'}</Text>
                  <Text numberOfLines={1} style={{ color: C.mid, fontSize: 12, fontFamily: F.r }}>shared in proportion to what each had</Text>
                </View>
                <Text style={{ color: C.white, fontSize: 14, fontVariant: ['tabular-nums'], fontFamily: F.s }}>{`${extra > 0 ? '' : '−'}${money(Math.abs(extra), read.currency)}`}</Text>
              </View>
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {parties.map((p) => (
              <View key={p} style={{ flexDirection: 'row', alignItems: 'center', flexGrow: 1, flexShrink: 1, flexBasis: parties.length > 3 ? '30%' : 0, gap: 8, minWidth: 0, paddingVertical: 8, paddingHorizontal: 10, backgroundColor: C.raised, borderRadius: 16 }}>
                <Face name={n(p)} color={faceColor(parties, p)} size={26} font={9} />
                <View style={{ minWidth: 0, flexShrink: 1 }}>
                  <Text numberOfLines={1} style={{ color: C.white, fontSize: 12, fontFamily: F.s }}>{n(p)}</Text>
                  <Text numberOfLines={1} style={{ color: C.white, fontSize: 13, fontVariant: ['tabular-nums'], fontFamily: F.b }}>{money(shares[p] ?? 0, read.currency)}</Text>
                </View>
              </View>
            ))}
          </View>
          <Pressable accessibilityRole="button" disabled={saving} onPress={() => void save()} style={({ pressed }) => ({ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, height: 52, backgroundColor: C.lime, borderRadius: 999, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
            <Ic n="check" size={17} color={C.ink} />
            <Text style={{ color: C.ink, fontSize: 16, lineHeight: 20, fontFamily: F.s }}>{`Save · ${Object.keys(shares).length} ${Object.keys(shares).length === 1 ? 'share' : 'shares'} to Settle up`}</Text>
          </Pressable>
        </>
      )}
      {error && read ? <Text style={{ color: C.coral, fontSize: 13, textAlign: 'center', fontFamily: F.s }}>{error}</Text> : null}
    </SheetFrame>
  );
}

const MUTED = 'rgba(245,245,247,0.55)';

const ImageIcon = () => (
  <Svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke={C.white} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <Rect width={18} height={18} x={3} y={3} rx={2} ry={2} />
    <Circle cx={9} cy={9} r={2} />
    <Path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
  </Svg>
);
const CameraIcon = ({ color }: { color: string }) => (
  <Svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <Path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
    <Circle cx={12} cy={13} r={3} />
  </Svg>
);
