'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

/** «باقي 5 ساعات و12 دقيقة» — نص المدة المتبقية حتى الإعلان المجاني التالي. */
export function remainingLabel(ms: number): string {
  const total = Math.max(1, Math.ceil(ms / 60_000));
  const h = Math.floor(total / 60), m = total % 60;
  const hours = h === 1 ? 'ساعة واحدة' : h === 2 ? 'ساعتان' : h >= 3 && h <= 10 ? `${h} ساعات` : `${h} ساعة`;
  const mins = m === 1 ? 'دقيقة واحدة' : m === 2 ? 'دقيقتان' : m >= 3 && m <= 10 ? `${m} دقائق` : `${m} دقيقة`;
  return h && m ? `${hours} و${mins}` : h ? hours : mins;
}

/** عدّ تنازلي حيّ؛ عند انتهائه تُحدَّث الصفحة فيظهر نموذج إضافة الإعلان تلقائياً. */
export function FreeAdCountdown({ at, initial }: { at: number; initial: string }) {
  const router = useRouter();
  const [text, setText] = useState(initial);
  useEffect(() => {
    const tick = () => {
      const left = at - Date.now();
      if (left <= 0) { router.refresh(); return; }
      setText(remainingLabel(left));
    };
    tick();
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, [at, router]);
  return <b className="whitespace-nowrap text-lg">{text}</b>;
}
