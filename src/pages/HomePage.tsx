import React, { useMemo, useState } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { MARKET_IMAGES } from '../data/seed-catalog.ts';
import { ProductCard } from '../components/ProductCard.tsx';
import { SafeImage } from '../components/SafeImage.tsx';

export const HomePage: React.FC = () => {
  const { catalog, navigate } = useApp();
  const [heroSearch, setHeroSearch] = useState('');
  const [selectedParent, setSelectedParent] = useState<string>('all');

  const parentCategories = useMemo(
    () => catalog.categories.filter((c) => !c.parentId).sort((a, b) => a.sortOrder - b.sortOrder),
    [catalog.categories]
  );

  const activeProducts = useMemo(
    () => catalog.products.filter((p) => p.status === 'ACTIVE'),
    [catalog.products]
  );

  const displayedProducts = useMemo(() => {
    const filtered =
      selectedParent === 'all'
        ? activeProducts.filter((p) => p.featured).length >= 9
          ? activeProducts.filter((p) => p.featured)
          : activeProducts
        : activeProducts.filter((p) => p.parentCategorySlug === selectedParent);
    return filtered.slice(0, 9);
  }, [activeProducts, selectedParent]);

  const activeVendors = useMemo(
    () => catalog.vendors.filter((v) => v.status === 'ACTIVE').slice(0, 4),
    [catalog.vendors]
  );

  const getProductVariants = (productId: string, variantIds: string[]) =>
    variantIds
      .map((id) => catalog.variants.get(id))
      .filter((v): v is NonNullable<typeof v> => Boolean(v && v.productId === productId));

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = heroSearch.trim();
    navigate(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
  };

  return (
    <div>
      {/* Section 1: Balanced 2-Column Editorial Hero */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 pb-16 lg:pt-14 lg:pb-20">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
          <div className="lg:col-span-5 flex flex-col justify-between py-2">
            <div>
              <p className="text-xs uppercase tracking-[0.16em] text-[#0B4F3A] font-medium mb-4">
                Lagos · Abuja · Abeokuta · Kano · Enugu
              </p>
              <h1 className="font-serif text-4xl sm:text-5xl lg:text-[54px] font-medium tracking-tight leading-[1.06] text-[#171614] text-balance">
                Independent Nigerian makers, one verified checkout.
              </h1>
              <p className="mt-5 text-[15px] leading-relaxed text-[#57534E] max-w-md">
                Shop indigo adire, single-origin pantry staples, raw shea skincare, studio audio, and hand-thrown pottery
                directly from vetted Nigerian stores with nationwide delivery.
              </p>
            </div>

            <div className="mt-8 space-y-4">
              <form onSubmit={submitSearch} className="flex border border-[#171614]/25 bg-white focus-within:border-[#0B4F3A]">
                <label htmlFor="hero-search" className="sr-only">
                  Search products, stores, or SKUs
                </label>
                <div className="pl-3.5 flex items-center text-[#78716C]">
                  <Search className="w-4 h-4" />
                </div>
                <input
                  id="hero-search"
                  type="text"
                  value={heroSearch}
                  onChange={(e) => setHeroSearch(e.target.value)}
                  placeholder="Search adire, kilishi, shea butter, pottery…"
                  className="flex-1 min-w-0 px-3 py-3 text-sm bg-transparent text-[#171614] placeholder:text-[#8A8377] focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-5 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] transition-colors shrink-0 cursor-pointer"
                >
                  Search
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-6 pt-1 text-sm">
                <button
                  type="button"
                  onClick={() => navigate('/search')}
                  className="inline-flex items-center gap-1.5 font-medium text-[#171614] hover:text-[#0B4F3A] underline underline-offset-4 cursor-pointer"
                >
                  Browse all {activeProducts.length} items
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/vendor')}
                  className="text-[#57534E] hover:text-[#171614] cursor-pointer"
                >
                  Open a store
                </button>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="relative h-full min-h-[300px] sm:min-h-[420px] lg:min-h-[460px] w-full overflow-hidden border border-[#E4E0D8] bg-[#ECE8DF]">
              <SafeImage
                src={MARKET_IMAGES.hero}
                alt="Curated Nigerian craft goods: hand-dyed adire textile, terracotta pottery, glass pantry jars, and raw shea butter in sunlit editorial studio"
                priority
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Featured Collection with Segmented Category Filter */}
      <section className="border-t border-[#E4E0D8] max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10">
          <div>
            <p className="text-xs uppercase tracking-[0.14em] text-[#57534E] mb-2">Featured Collection</p>
            <h2 className="font-serif text-3xl sm:text-4xl font-medium tracking-tight text-[#171614] text-balance">
              Fresh from verified stores
            </h2>
          </div>

          <div className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-[#E4E0D8]">
            <button
              type="button"
              onClick={() => setSelectedParent('all')}
              className={`px-3.5 py-2 text-sm whitespace-nowrap transition-colors cursor-pointer ${
                selectedParent === 'all'
                  ? 'text-[#0B4F3A] font-medium border-b-2 border-[#0B4F3A] -mb-[1px]'
                  : 'text-[#57534E] hover:text-[#171614]'
              }`}
            >
              All
            </button>
            {parentCategories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedParent(cat.slug)}
                className={`px-3.5 py-2 text-sm whitespace-nowrap transition-colors cursor-pointer ${
                  selectedParent === cat.slug
                    ? 'text-[#0B4F3A] font-medium border-b-2 border-[#0B4F3A] -mb-[1px]'
                    : 'text-[#57534E] hover:text-[#171614]'
                }`}
              >
                {cat.name}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-7 gap-y-10">
          {displayedProducts.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              variants={getProductVariants(product.id, product.variantIds)}
            />
          ))}
        </div>

        <div className="mt-12 pt-8 border-t border-[#E4E0D8] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <p className="text-sm text-[#57534E]">
            Showing {displayedProducts.length} curated items in{' '}
            <span className="text-[#171614] font-medium">
              {selectedParent === 'all'
                ? 'All categories'
                : parentCategories.find((c) => c.slug === selectedParent)?.name}
            </span>
          </p>
          <button
            type="button"
            onClick={() => navigate(selectedParent === 'all' ? '/search' : `/c/${selectedParent}`)}
            className="inline-flex items-center gap-2 px-5 py-2.5 border border-[#171614] text-sm font-medium text-[#171614] hover:bg-[#171614] hover:text-white transition-colors cursor-pointer self-start sm:self-auto"
          >
            View full catalog
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </section>

      {/* Section 3: Curated Stores + Concrete Checkout Guarantees */}
      <section className="border-t border-[#E4E0D8] bg-[#F2F0EB]/65">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
            <div>
              <p className="text-xs uppercase tracking-[0.14em] text-[#57534E] mb-2">Verified Sellers</p>
              <h2 className="font-serif text-3xl font-medium tracking-tight text-[#171614] text-balance">
                Meet the ateliers &amp; kitchens
              </h2>
            </div>
            <button
              type="button"
              onClick={() => navigate('/stores')}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#0B4F3A] hover:underline underline-offset-4 cursor-pointer self-start sm:self-auto"
            >
              All {catalog.vendors.filter((v) => v.status === 'ACTIVE').length} stores
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {activeVendors.map((vendor) => (
              <article
                key={vendor.id}
                onClick={() => navigate(`/stores/${vendor.slug}`)}
                className="group cursor-pointer bg-[#FAF9F6] border border-[#E4E0D8] transition-transform duration-200 hover:-translate-y-0.5 flex flex-col"
              >
                <div className="aspect-[16/10] w-full overflow-hidden bg-[#ECE8DF]">
                  <SafeImage
                    src={vendor.bannerUrl || MARKET_IMAGES.home}
                    alt={vendor.name}
                    fallbackLabel={vendor.name}
                    className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                  />
                </div>
                <div className="p-5 flex-1 flex flex-col justify-between">
                  <div>
                    <p className="text-[11px] uppercase tracking-[0.12em] text-[#57534E]">
                      {vendor.city}, {vendor.state}
                    </p>
                    <h3 className="font-serif text-lg font-medium text-[#171614] group-hover:text-[#0B4F3A] mt-1">
                      {vendor.name}
                    </h3>
                    <p className="text-xs leading-relaxed text-[#57534E] mt-2 line-clamp-2">
                      {vendor.tagline || vendor.description}
                    </p>
                  </div>
                  <p className="text-xs text-[#0B4F3A] font-medium mt-4 pt-3 border-t border-[#E4E0D8] tabular-nums">
                    {vendor.ratingAvg.toFixed(1)} ★ ({vendor.ratingCount}) · {vendor.payoutVerified ? 'Verified payout' : 'Onboarding'}
                  </p>
                </div>
              </article>
            ))}
          </div>

          {/* 3 Concrete Transactional Trust Guarantees */}
          <div className="mt-14 pt-12 border-t border-[#DED9CE] grid grid-cols-1 md:grid-cols-3 gap-8">
            <div>
              <p className="font-mono text-xs text-[#0B4F3A] uppercase tracking-wider mb-2">01 · Atomic Stock Holds</p>
              <h3 className="text-base font-medium text-[#171614] mb-1.5">Zero overselling at checkout</h3>
              <p className="text-sm leading-relaxed text-[#57534E]">
                Every item is reserved inside an ACID transaction before payment begins. Unpaid holds expire automatically
                after {catalog.settings.reservationTtlMinutes} minutes so inventory returns safely.
              </p>
            </div>
            <div>
              <p className="font-mono text-xs text-[#0B4F3A] uppercase tracking-wider mb-2">02 · Signed Paystack Verification</p>
              <h3 className="text-base font-medium text-[#171614] mb-1.5">Every Naira verified server-side</h3>
              <p className="text-sm leading-relaxed text-[#57534E]">
                Orders settle strictly once after HMAC-SHA512 webhook verification and server-side Paystack checks for
                exact integer kobo amount and NGN currency. Duplicate charges auto-refund.
              </p>
            </div>
            <div>
              <p className="font-mono text-xs text-[#0B4F3A] uppercase tracking-wider mb-2">03 · Multi-Vendor Split</p>
              <h3 className="text-base font-medium text-[#171614] mb-1.5">One bag, separate store tracking</h3>
              <p className="text-sm leading-relaxed text-[#57534E]">
                Combine items across sellers in a single payment. Dynamic flat splits route exact earnings to each
                store&apos;s verified subaccount while you track every shipment independently.
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
