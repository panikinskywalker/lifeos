import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import type { ObjectRecord } from '@core/domain/types';
import { useLive, useOS } from '@ui/hooks';
import { useTheme } from '@ui/theme/ThemeProvider';
import { Button, Icon, IconButton, Sheet, Text, TextField, useToast } from '@ui/kit';
import { addSpace, removeSpace, SPACE_ICONS, spaceNamed, spaces, thingsIn, type SpaceData } from '@modules/inventory';

/**
 * Spaces, changed: Edit on Home lists them to reorder, rename or add; one
 * space's sheet has its name, its icon and Delete. What's kept in a deleted
 * space moves to one you pick. The Clothes space can't be deleted: clothing
 * Assets need it.
 */

type Space = ObjectRecord<SpaceData>;

/** A new space, or an existing one's name and icon. */
export function SpaceSheet({ space, visible, onClose, onSaved, onRemoved }: { space?: Space; visible: boolean; onClose: () => void; onSaved?: (s: Space) => void; onRemoved?: () => void }) {
  const os = useOS();
  const t = useTheme();
  const toast = useToast();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('box');
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    if (!visible) return;
    setName(space?.title ?? '');
    setIcon(space?.data.icon ?? 'box');
    setMoving(false);
    // Only what it opened with: a change elsewhere doesn't overwrite what you're typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, space?.id]);
  const d = useLive((o) => ({ things: space ? thingsIn(o, space.id) : 0, others: spaces(o).filter((s) => s.id !== space?.id && s.data.holds !== 'clothes') }), [space?.id]);

  const save = () => {
    const title = name.trim();
    if (!title) return toast.show({ message: 'Give it a name', icon: 'info' });
    const same = spaceNamed(os, title);
    if (same && same.id !== space?.id) return toast.show({ message: `There’s already a ${same.title}`, icon: 'info' });
    const saved = space ? os.records.update<SpaceData>(space.id, { title, data: { icon } }, 'user') : addSpace(os, title, icon);
    onClose();
    onSaved?.(saved);
  };
  const remove = (to?: Space) => {
    if (!space) return;
    const undo = removeSpace(os, space.id, to?.id);
    onClose();
    onRemoved?.();
    toast.show({ message: to ? `${space.title} deleted, its things are in ${to.title}` : `${space.title} deleted`, icon: 'trash', undo });
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={moving ? `Where do its ${d.things === 1 ? 'one thing' : `${d.things} things`} go?` : space ? `Edit ${space.title}` : 'New space'} footer={moving ? undefined : <Button title={space ? 'Save' : 'Add space'} block onPress={save} />}>
      {moving ? (
        <View style={{ gap: 4 }}>
          {d.others.map((s) => (
            <Pressable key={s.id} accessibilityRole="button" onPress={() => remove(s)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, opacity: pressed ? 0.7 : 1 })}>
              <Icon name={s.data.icon ?? 'box'} size={18} color={t.c.fg.secondary} />
              <Text variant="rowTitle" numberOfLines={1} style={{ flex: 1 }}>{s.title}</Text>
            </Pressable>
          ))}
        </View>
      ) : (
        <View style={{ gap: 16 }}>
          <TextField label="Name" value={name} onChange={setName} placeholder="Balcony, Guest room…" autoFocus={!space} autoCapitalize="words" />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {SPACE_ICONS.map((o) => {
              const on = icon === o.value;
              return (
                <Pressable key={o.value} accessibilityRole="button" accessibilityLabel={`${o.label} icon`} accessibilityState={{ selected: on }} onPress={() => setIcon(o.value)} style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? t.c.fg.primary : t.c.bg.tileRaised }}>
                  <Icon name={o.value} size={20} color={on ? t.c.bg.ground : t.c.fg.primary} />
                </Pressable>
              );
            })}
          </View>
          {space && space.data.holds !== 'clothes' && d.others.length ? <Button title="Delete space" icon="trash" variant="secondary" block onPress={() => (d.things ? setMoving(true) : remove())} /> : null}
        </View>
      )}
    </Sheet>
  );
}

/** Edit on Home's Spaces: tap one to change it, the arrows reorder, and add one. */
export function SpacesSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const os = useOS();
  const t = useTheme();
  const list = useLive((o) => spaces(o), []);
  const [open, setOpen] = useState<Space | 'new' | null>(null);
  const swap = (i: number, j: number) => {
    const next = [...list];
    [next[i], next[j]] = [next[j]!, next[i]!];
    os.db.transaction(() => next.forEach((s, order) => os.records.update<SpaceData>(s.id, { data: { order } }, 'user')));
  };
  // One sheet at a time: the list closes, then the space's opens.
  const go = (to: Space | 'new') => {
    onClose();
    setTimeout(() => setOpen(to), 160);
  };
  return (
    <>
      <Sheet visible={visible} onClose={onClose} title="Spaces" footer={<Button title="Add a space" icon="plus" block onPress={() => go('new')} />}>
        <View style={{ gap: 4 }}>
          {list.map((s, i) => (
            <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 52 }}>
              <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${s.title}`} onPress={() => go(s)} style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, opacity: pressed ? 0.7 : 1 })}>
                <Icon name={s.data.icon ?? 'box'} size={18} color={t.c.fg.secondary} />
                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '500', color: t.c.fg.primary }}>{s.title}</Text>
                <Icon name="edit" size={14} color={t.c.fg.tertiary} />
              </Pressable>
              <IconButton icon="chevron-up" filled accessibilityLabel={`Move ${s.title} up`} disabled={i === 0} onPress={() => swap(i, i - 1)} />
              <IconButton icon="chevron-down" filled accessibilityLabel={`Move ${s.title} down`} disabled={i === list.length - 1} onPress={() => swap(i, i + 1)} />
            </View>
          ))}
        </View>
      </Sheet>
      <SpaceSheet space={open && open !== 'new' ? open : undefined} visible={!!open} onClose={() => setOpen(null)} />
    </>
  );
}
