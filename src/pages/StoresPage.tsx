import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, MapPin, ShieldCheck, Star } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatNaira } from '../lib/money.ts';
import type { ShippingZone } from '../lib/types.ts';
import { fetchVendorShippingZones } from '../services/marketplace.ts';
import { MARKET_IMAGES } from '../data/seed-catalog.ts';
import { SafeImage } from '../components/SafeImage.tsx';
import { ProductCard } from '../components/ProductCard.tsx';

interface StoresPageProps {
  slug?: string;
}

export const StoresPage: React.FC<StoresPageProps> = ({ slug }) => {
  const { catalog, navigate } = useApp();
  const [zones, setZones] = useState<ShippingZone[]>([]);

  const activeVendors = useMemo(
    () => catalog.vendors.filter((v) => v.status === 'ACTIVE').sort((a, b) => b.ratingAvg - a.ratingAvg),
    [catalog.vendors]
  );

  const selectedVendor = useMemo(
    () => (slug ? catalog.vendors.find((v) => v.slug === slug) : undefined),
    [catalog.vendors, slug]
  );

  useEffect(() => {
    if (!selectedVendor) {
      setZones([]);
      return;
    }
    fetchVendorShippingZones(selectedVendor.id, selectedVendor.shippingZones).then(setZones);
  }, [selectedVendor]);

  if (slug && !selectedVendor) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center">
        <h1 className="font-serif text-3xl text-[#171614] mb-3">Store not found</h1>
        <p className="text-sm text-[#57534E] mb-6">This storefront may be pending review or unavailable.</p>
        <button
          type="button"
          onClick={() => navigate('/stores')}
          className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm font-medium cursor-pointer"
        >
          Browse all stores
        </button>
      </div>
    );
  }

  // Single Store Public Profile
  if (selectedVendor) {
    const storeProducts = catalog.products.filter(
      (p) => p.vendorId === selectedVendor.id && p.status === 'ACTIVE'
    );

    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <button
          type="button"
          onClick={() => navigate('/stores')}
          className="inline-flex items-center gap-1.5 text-xs text-[#57534E] hover:text-[#0B4F3A] mb-6 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          All stores
        </button>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch border-b border-[#E4E0D8] pb-10">
          <div className="lg:col-span-5 aspect-[16/10] lg:aspect-auto min-h-[220px] overflow-hidden border border-[#E4E0D8] bg-[#ECE8DF]">
            <SafeImage
              src={selectedVendor.bannerUrl || MARKET_IMAGES.home}
              alt={selectedVendor.name}
              fallbackLabel={selectedVendor.name}
              priority
              className="w-full h-full object-cover"
            />
          </div>
          <div className="lg:col-span-7 flex flex-col justify-between py-1">
            <div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-[#57534E] mb-2">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-[#0B4F3A]" />
                  {selectedVendor.city}, {selectedVendor.state}
                </span>
                <span>·</span>
                <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[#171614]">
                  <Star className="w-3 h-3 fill-[#B45309] text-[#B45309]" />
                  {selectedVendor.ratingAvg > 0 ? selectedVendor.ratingAvg.toFixed(1) : 'New'} ({selectedVendor.ratingCount})
                </span>
                {selectedVendor.payoutVerified && (
                  <>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1 text-[#0B4F3A] font-medium">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Verified Paystack Seller
                    </span>
                  </>
                )}
              </div>
              <h1 className="font-serif text-3xl sm:text-4xl font-medium tracking-tight text-[#171614]">
                {selectedVendor.name}
              </h1>
              {selectedVendor.tagline && (
                <p className="text-sm font-medium text-[#57534E] mt-1">{selectedVendor.tagline}</p>
              )}
              <p className="text-sm leading-relaxed text-[#3F3D39] mt-4 max-w-2xl">
                {selectedVendor.description}
              </p>
            </div>

            <div className="mt-6 pt-5 border-t border-[#E4E0D8] grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-[#57534E]">
              <div>
                <p className="font-medium text-[#171614] mb-1">Shipping policy</p>
                <p className="leading-relaxed">{selectedVendor.shippingPolicy || 'Ships nationwide within 1–3 business days.'}</p>
              </div>
              <div>
                <p className="font-medium text-[#171614] mb-1">Return policy</p>
                <p className="leading-relaxed">{selectedVendor.returnPolicy || 'Returns accepted within 7 days for unused items.'}</p>
              </div>
            </div>
          </div>
        </div>

        {/* Store Catalog */}
        <section className="py-12">
          <div className="flex items-baseline justify-between mb-8">
            <h2 className="font-serif text-2xl font-medium text-[#171614]">
              Catalog ({storeProducts.length})
            </h2>
          </div>

          {storeProducts.length === 0 ? (
            <p className="text-sm text-[#57534E] py-8">This store has not published any active products yet.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-7 gap-y-10">
              {storeProducts.map((p) => (
                <ProductCard
                  key={p.id}
                  product={p}
                  variants={p.variantIds
                    .map((id) => catalog.variants.get(id))
                    .filter((v): v is NonNullable<typeof v> => Boolean(v))}
                />
              ))}
            </div>
          )}
        </section>

        {/* Shipping Zones & Fees */}
        {zones.length > 0 && (
          <section className="pt-10 border-t border-[#E4E0D8]">
            <h2 className="font-serif text-2xl font-medium text-[#171614] mb-5">
              Nigerian delivery zones &amp; fees
            </h2>
            <div className="overflow-x-auto border border-[#E4E0D8] bg-white">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#F2F0EB] border-b border-[#E4E0D8] text-xs uppercase tracking-wider text-[#57534E]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Zone</th>
                    <th className="px-4 py-3 font-medium">Covered states</th>
                    <th className="px-4 py-3 font-medium text-right">Fee</th>
                    <th className="px-4 py-3 font-medium text-right">Est. transit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E4E0D8]">
                  {zones.map((z) => (
                    <tr key={z.id}>
                      <td className="px-4 py-3 font-medium text-[#171614] whitespace-nowrap">{z.name}</td>
                      <td className="px-4 py-3 text-xs text-[#57534E]">
                        {z.states.length >= 30 ? 'All remaining Nigerian states & FCT' : z.states.join(', ')}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-right text-[#171614] whitespace-nowrap">
                        {formatNaira(z.feeKobo)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-right text-[#57534E] whitespace-nowrap">
                        {z.etaDays} {z.etaDays === 1 ? 'day' : 'days'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    );
  }

  // Stores Directory
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div className="pb-8 border-b border-[#E4E0D8] flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.14em] text-[#57534E] mb-2">Directory</p>
          <h1 className="font-serif text-3xl sm:text-4xl font-medium tracking-tight text-[#171614]">
            Verified Nigerian stores
          </h1>
          <p className="text-sm text-[#57534E] mt-2 max-w-xl">
            Every seller undergoes identity &amp; payout verification before publishing listings. Shop multiple stores in
            one cart with independent courier tracking.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/vendor')}
          className="px-5 py-2.5 border border-[#171614] text-sm font-medium text-[#171614] hover:bg-[#171614] hover:text-white transition-colors self-start sm:self-auto cursor-pointer"
        >
          Apply to sell
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-7 pt-10">
        {activeVendors.map((v) => {
          const itemCount = catalog.products.filter((p) => p.vendorId === v.id && p.status === 'ACTIVE').length;
          return (
            <article
              key={v.id}
              onClick={() => navigate(`/stores/${v.slug}`)}
              className="group cursor-pointer bg-white border border-[#E4E0D8] transition-transform duration-200 hover:-translate-y-0.5 flex flex-col"
            >
              <div className="aspect-[16/10] w-full overflow-hidden bg-[#ECE8DF]">
                <SafeImage
                  src={v.bannerUrl || MARKET_IMAGES.home}
                  alt={v.name}
                  fallbackLabel={v.name}
                  className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                />
              </div>
              <div className="p-5 flex-1 flex flex-col justify-between">
                <div>
                  <p className="text-[11px] uppercase tracking-[0.12em] text-[#57534E]">
                    {v.city}, {v.state}
                  </p>
                  <h2 className="font-serif text-lg font-medium text-[#171614] group-hover:text-[#0B4F3A] mt-1">
                    {v.name}
                  </h2>
                  <p className="text-xs leading-relaxed text-[#57534E] mt-2 line-clamp-3">
                    {v.description}
                  </p>
                </div>
                <div className="mt-5 pt-3 border-t border-[#E4E0D8] flex items-center justify-between text-xs text-[#57534E] font-mono tabular-nums">
                  <span>{itemCount} {itemCount === 1 ? 'item' : 'items'}</span>
                  <span className="text-[#171614]">
                    {v.ratingAvg > 0 ? `${v.ratingAvg.toFixed(1)}★ (${v.ratingCount})` : 'New'}
                  </span>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
};
