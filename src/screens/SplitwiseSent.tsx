import { useEffect } from 'react';
import { AppState } from 'react-native';
import { setSwConfig, swConfig, swNewsLine } from '@modules/finance/splitwise';
import { useLive, useOS } from '@ui/hooks';
import { useToast } from '@ui/kit';

/** After the "saved" message and its Undo have had their time. */
const AFTER_MS = 4000;

/** Says once when spends have gone to Splitwise: a few seconds after they went, or when you next open the app. */
export function SplitwiseSent() {
  const os = useOS();
  const toast = useToast();
  const waiting = useLive((o) => (swConfig(o).news ?? []).length, []);
  useEffect(() => {
    if (!waiting) return;
    let timer: ReturnType<typeof setTimeout>;
    const tell = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const news = swConfig(os).news ?? [];
        if (AppState.currentState !== 'active' || !news.length) return;
        toast.show({ message: swNewsLine(news), icon: 'check' });
        setSwConfig(os, { news: [] });
      }, AFTER_MS);
    };
    tell();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && tell());
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, [os, toast, waiting]);
  return null;
}
