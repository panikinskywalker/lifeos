import { Linking, Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import type { LifeOSContext } from '@core/registry/context';
import { persistAttachment } from '@ui/lib/files';

/**
 * A trip's papers on the phone: pick one (a photo, or a PDF or other file),
 * kept in the app's own folder; open one in the phone's own viewer (a PDF in
 * the PDF viewer). A file of the app's own is handed over as a content link,
 * which Android needs to let another app read it.
 */

export interface PickedPaper {
  uri: string;
  name: string;
  mime: string;
  size: number;
}

export async function pickPaper(how: 'camera' | 'photo' | 'file'): Promise<PickedPaper | null> {
  try {
    if (how === 'file') {
      const r = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false, type: ['application/pdf', 'image/*', '*/*'] });
      const a = r.canceled ? null : r.assets?.[0];
      if (!a) return null;
      return { uri: await persistAttachment(a.uri, a.name), name: a.name, mime: a.mimeType ?? 'application/octet-stream', size: a.size ?? 0 };
    }
    if (how === 'camera') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return null;
    }
    const r = how === 'camera' ? await ImagePicker.launchCameraAsync({ quality: 0.8 }) : await ImagePicker.launchImageLibraryAsync({ quality: 0.8, mediaTypes: ['images'] });
    const a = r.canceled ? null : r.assets?.[0];
    if (!a) return null;
    const name = a.fileName ?? `paper-${Date.now()}.jpg`;
    return { uri: await persistAttachment(a.uri, name), name, mime: a.mimeType ?? 'image/jpeg', size: a.fileSize ?? 0 };
  } catch {
    return null;
  }
}

/** Open a file in the phone's viewer; false when it can't be opened. */
export async function openFileOnPhone(ctx: LifeOSContext, uri: string, mime: string): Promise<boolean> {
  try {
    if (Platform.OS === 'android' && ctx.device?.folders?.open) {
      let target = uri;
      if (uri.startsWith('file://')) {
        const { getContentUriAsync } = await import('expo-file-system/legacy');
        target = await getContentUriAsync(uri);
      }
      await ctx.device.folders.open(target, mime);
      return true;
    }
    await Linking.openURL(uri);
    return true;
  } catch {
    return false;
  }
}

/** The phone's app store, searched for an app by name. */
export const storeLink = (app: string) => (Platform.OS === 'ios' ? `https://apps.apple.com/search?term=${encodeURIComponent(app)}` : `https://play.google.com/store/search?q=${encodeURIComponent(app)}&c=apps`);
