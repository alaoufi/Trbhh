'use client';
import { useFormStatus } from 'react-dom';
import { HardDriveDownload, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** زر «إنشاء نسخة»: يتعطّل ويتغيّر نصه فور الضغط فلا يبدو أن شيئاً لم يحدث. */
export function BackupSubmit() {
  const { pending } = useFormStatus();
  return (
    <Button className="gap-2" disabled={pending}>
      {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <HardDriveDownload className="h-4 w-4" />}
      {pending ? 'جارٍ أخذ النسخة… انتظر' : 'إنشاء نسخة احتياطية الآن'}
    </Button>
  );
}
