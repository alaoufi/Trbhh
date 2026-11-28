import { getAdMaxImages, adRepeatGuardOn } from '@/lib/settings';
import { prisma } from '@/lib/prisma';
import { notFound, redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import { getCountries, getCities, getAreas, getAdForEdit } from '@/lib/data';
import { AdForm } from '@/components/ad-form';
import { getCategoryFormConfig } from '@/lib/ad-categories/service';
import { updateAdAction } from '../../actions';

export const metadata = { title: 'تعديل الإعلان' };

export default async function EditAdPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; hours?: string }> }) {
  const session = await getSession();
  if (!session) redirect('/login');
  const { id } = await params;
  const { error, hours, cmsg } = await searchParams as { error?: string; hours?: string; cmsg?: string };
  const [initial, countries, cities, areas] = await Promise.all([
    getAdForEdit(Number(id), session.uid),
    getCountries(), getCities(), getAreas(),
  ]);
  if (!initial) notFound();
  const [dealsOn, stockOn] = await Promise.all([
    import('@/lib/store-extras').then((m) => m.dealsEnabled()).catch(() => false),
    import('@/lib/store-extras').then((m) => m.stockEnabled()).catch(() => false),
  ]);
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">تعديل الإعلان</h1>
      <AdForm
        repeatGuard={await adRepeatGuardOn()}
        maxImages={Math.max(0, (await getAdMaxImages()) - (await prisma.photos.count({ where: { other_id: BigInt(Number(id)) } }).catch(() => 0)))}
        categoryConfig={await getCategoryFormConfig()}
        allowOldPrice={dealsOn}
        allowStock={stockOn}
        action={updateAdAction}
        countries={countries}
        cities={cities}
        areas={areas}
        initial={initial}
        submitLabel="حفظ التعديلات"
        error={error}
        categoryError={cmsg}
        gapHours={hours}
      />
    </div>
  );
}
