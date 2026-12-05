import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Minus, Plus, ShieldCheck, Star, Truck } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatLagosDateTime, formatNaira } from '../lib/money.ts';
import type { Review } from '../lib/types.ts';
import { fetchProductReviews } from '../services/marketplace.ts';
import { SafeImage } from '../components/SafeImage.tsx';
import { ProductCard } from '../components/ProductCard.tsx';

interface ProductDetailPageProps {
  slug: string;
}

export const ProductDetailPage: React.FC<ProductDetailPageProps> = ({ slug }) => {
  const { catalog, navigate, addToCart } = useApp();

  const product = useMemo(
    () => catalog.products.find((p) => p.slug === slug),
    [catalog.products, slug]
  );

  const vendor = useMemo(
    () => (product ? catalog.vendors.find((v) => v.id === product.vendorId) : undefined),
    [catalog.vendors, product]
  );

  const variants = useMemo(() => {
    if (!product) return [];
    return product.variantIds
      .map((id) => catalog.variants.get(id))
      .filter((v): v is NonNullable<typeof v> => Boolean(v));
  }, [catalog.variants, product]);

  const [selectedVariantId, setSelectedVariantId] = useState<string>('');
  const [selectedImageIdx, setSelectedImageIdx] = useState(0);
  const [quantity, setQuantity] = useState(1);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [addedFeedback, setAddedFeedback] = useState(false);

  useEffect(() => {
    if (variants.length > 0) {
      const firstInStock = variants.find((v) => v.quantityAvailable > 0) || variants[0];
      setSelectedVariantId(firstInStock.variantId);
      setQuantity(1);
      setSelectedImageIdx(0);
    }
  }, [product?.id, variants.length]);

  useEffect(() => {
    if (!product) return;
    setReviewsLoading(true);
    fetchProductReviews(product.id)
      .then(setReviews)
      .finally(() => setReviewsLoading(false));
  }, [product]);

  const activeVariant = useMemo(
    () => variants.find((v) => v.variantId === selectedVariantId) || variants[0],
    [variants, selectedVariantId]
  );

  // Inject clean Product JSON-LD via DOM textContent (no raw HTML injection)
  useEffect(() => {
    if (!product || !activeVariant) return;
    const scriptId = 'naija-market-product-jsonld';
    let el = document.getElementById(scriptId) as HTMLScriptElement | null;
    if (!el) {
      el = document.createElement('script');
      el.id = scriptId;
      el.type = 'application/ld+json';
      document.head.appendChild(el);
    }
    const ld = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.title,
      description: product.description,
      sku: activeVariant.sku,
      brand: { '@type': 'Brand', name: product.vendorName },
      image: product.images.map((img) => (img.startsWith('http') ? img : `${window.location.origin}${img}`)),
      offers: {
        '@type': 'Offer',
        priceCurrency: 'NGN',
        price: (activeVariant.priceKobo / 100).toFixed(2),
        availability:
          activeVariant.quantityAvailable > 0
            ? 'https://schema.org/InStock'
            : 'https://schema.org/OutOfStock',
      },
      ...(product.ratingCount > 0
        ? {
            aggregateRating: {
              '@type': 'AggregateRating',
              ratingValue: product.ratingAvg,
              reviewCount: product.ratingCount,
            },
          }
        : {}),
    };
    el.textContent = JSON.stringify(ld);
    return () => {
      el?.remove();
    };
  }, [product, activeVariant]);

  const relatedProducts = useMemo(() => {
    if (!product) return [];
    return catalog.products
      .filter((p) => p.status === 'ACTIVE' && p.id !== product.id && p.parentCategorySlug === product.parentCategorySlug)
      .slice(0, 3);
  }, [catalog.products, product]);

  const ratingHistogram = useMemo(() => {
    const counts = [0, 0, 0, 0, 0];
    for (const r of reviews) {
      const idx = Math.max(1, Math.min(5, Math.round(r.rating))) - 1;
      counts[idx]++;
    }
    return [5, 4, 3, 2, 1].map((star) => ({
      star,
      count: counts[star - 1],
      pct: reviews.length > 0 ? Math.round((counts[star - 1] / reviews.length) * 100) : 0,
    }));
  }, [reviews]);

  if (!product) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center">
        <h1 className="font-serif text-3xl text-[#171614] mb-3">Product not found</h1>
        <p className="text-sm text-[#57534E] mb-6">
          This listing may have been archived or moved by the seller.
        </p>
        <button
          type="button"
          onClick={() => navigate('/search')}
          className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm font-medium cursor-pointer"
        >
          Back to catalog
        </button>
      </div>
    );
  }

  const outOfStock = !activeVariant || activeVariant.quantityAvailable <= 0;
  const maxQty = activeVariant ? Math.min(20, Math.max(1, activeVariant.quantityAvailable)) : 1;

  const handleAdd = async () => {
    if (!activeVariant || outOfStock) return;
    await addToCart(
      {
        variantId: activeVariant.variantId,
        productId: product.id,
        vendorId: product.vendorId,
        quantity,
      },
      true
    );
    setAddedFeedback(true);
    window.setTimeout(() => setAddedFeedback(false), 1500);
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-24 lg:pb-16">
      {/* Breadcrumb */}
      <div className="flex items-center justify-between mb-6 text-xs text-[#78716C]">
        <div className="flex items-center gap-1.5 truncate">
          <button type="button" onClick={() => navigate('/search')} className="inline-flex items-center gap-1 hover:text-[#0B4F3A] cursor-pointer">
            <ArrowLeft className="w-3.5 h-3.5" />
            Shop
          </button>
          <span>/</span>
          <button
            type="button"
            onClick={() => navigate(`/c/${product.parentCategorySlug}`)}
            className="hover:text-[#0B4F3A] capitalize cursor-pointer"
          >
            {product.parentCategorySlug.replace(/-/g, ' ')}
          </button>
          <span>/</span>
          <span className="text-[#171614] truncate">{product.title}</span>
        </div>
      </div>

      {/* Main Asymmetric PDP Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
        {/* Gallery Left */}
        <div className="lg:col-span-7 space-y-3 lg:sticky lg:top-24">
          <div className="aspect-[4/3] w-full overflow-hidden border border-[#E4E0D8] bg-[#ECE8DF]">
            <SafeImage
              src={product.images[selectedImageIdx] || product.images[0]}
              alt={`${product.title} — ${activeVariant?.optionLabel || ''}`}
              cropClass={product.imageCrop || 'object-center'}
              fallbackLabel={product.vendorName}
              priority
              className="w-full h-full object-cover"
            />
          </div>
          {product.images.length > 1 && (
            <div className="grid grid-cols-4 gap-3">
              {product.images.map((img, i) => (
                <button
                  key={`${img}_${i}`}
                  type="button"
                  onClick={() => setSelectedImageIdx(i)}
                  className={`aspect-[4/3] overflow-hidden border cursor-pointer ${
                    i === selectedImageIdx ? 'border-[#0B4F3A] ring-1 ring-[#0B4F3A]' : 'border-[#E4E0D8]'
                  }`}
                >
                  <SafeImage src={img} alt={`${product.title} view ${i + 1}`} cropClass={product.imageCrop || 'object-center'} />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Purchase Column Right */}
        <div className="lg:col-span-5 space-y-6">
          <div className="border-b border-[#E4E0D8] pb-5">
            <div className="flex items-center gap-2 text-xs text-[#57534E] mb-2">
              <button
                type="button"
                onClick={() => navigate(`/stores/${product.vendorSlug}`)}
                className="font-medium text-[#0B4F3A] hover:underline underline-offset-4 cursor-pointer"
              >
                {product.vendorName}
              </button>
              {product.origin && (
                <>
                  <span>·</span>
                  <span>{product.origin}</span>
                </>
              )}
              {product.ratingCount > 0 && (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[#171614]">
                    <Star className="w-3 h-3 fill-[#B45309] text-[#B45309]" />
                    {product.ratingAvg.toFixed(1)} ({product.ratingCount})
                  </span>
                </>
              )}
            </div>

            <h1 className="font-serif text-3xl sm:text-4xl font-medium tracking-tight text-[#171614] leading-tight text-balance">
              {product.title}
            </h1>

            <div className="mt-4 flex items-baseline gap-3">
              <p className="font-mono text-2xl font-semibold tabular-nums text-[#171614]">
                {activeVariant ? formatNaira(activeVariant.priceKobo) : formatNaira(product.minPriceKobo)}
              </p>
              {activeVariant && (
                <span className="font-mono text-xs text-[#78716C]">SKU {activeVariant.sku}</span>
              )}
            </div>
          </div>

          <p className="text-[15px] leading-relaxed text-[#3F3D39]">{product.description}</p>

          {/* Variant Selector */}
          {variants.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-2.5">
                <p className="text-xs uppercase tracking-[0.12em] font-medium text-[#57534E]">
                  Option: <span className="text-[#171614] normal-case tracking-normal">{activeVariant?.optionLabel}</span>
                </p>
                {activeVariant && (
                  <p
                    className={`text-xs font-medium tabular-nums ${
                      activeVariant.quantityAvailable === 0
                        ? 'text-[#B91C1C]'
                        : activeVariant.quantityAvailable <= activeVariant.lowStockThreshold
                        ? 'text-[#B45309]'
                        : 'text-[#15803D]'
                    }`}
                  >
                    {activeVariant.quantityAvailable === 0
                      ? 'Out of stock'
                      : `${activeVariant.quantityAvailable} available`}
                    {activeVariant.quantityReserved > 0 ? ` · ${activeVariant.quantityReserved} held in checkout` : ''}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {variants.map((v) => {
                  const selected = v.variantId === activeVariant?.variantId;
                  const soldOut = v.quantityAvailable <= 0;
                  return (
                    <button
                      key={v.variantId}
                      type="button"
                      onClick={() => {
                        setSelectedVariantId(v.variantId);
                        setQuantity(1);
                      }}
                      className={`px-3.5 py-2.5 text-left border transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#0B4F3A] bg-[#0B4F3A]/5 text-[#171614]'
                          : 'border-[#D6D1C7] bg-white text-[#171614] hover:border-[#171614]'
                      } ${soldOut ? 'opacity-55' : ''}`}
                    >
                      <div className="text-xs font-medium line-clamp-1">{v.optionLabel}</div>
                      <div className="flex items-center justify-between mt-0.5 font-mono text-[11px] tabular-nums text-[#57534E]">
                        <span>{formatNaira(v.priceKobo)}</span>
                        <span>{soldOut ? 'Sold out' : `${v.quantityAvailable} left`}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Quantity + Add to Bag */}
          <div className="flex items-stretch gap-3 pt-1">
            <div className="inline-flex items-center border border-[#D6D1C7] bg-white">
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                disabled={outOfStock || quantity <= 1}
                aria-label="Decrease quantity"
                className="w-10 h-12 flex items-center justify-center text-[#57534E] hover:text-[#171614] disabled:opacity-35 cursor-pointer"
              >
                <Minus className="w-4 h-4" />
              </button>
              <span className="w-10 text-center font-mono text-sm tabular-nums">{quantity}</span>
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.min(maxQty, q + 1))}
                disabled={outOfStock || quantity >= maxQty}
                aria-label="Increase quantity"
                className="w-10 h-12 flex items-center justify-center text-[#57534E] hover:text-[#171614] disabled:opacity-35 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              disabled={outOfStock}
              onClick={handleAdd}
              className="flex-1 h-12 px-6 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] disabled:opacity-45 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              {outOfStock ? (
                'Currently out of stock'
              ) : addedFeedback ? (
                <>
                  <Check className="w-4 h-4" />
                  Added to bag
                </>
              ) : (
                `Add to bag · ${activeVariant ? formatNaira(activeVariant.priceKobo * quantity) : ''}`
              )}
            </button>
          </div>

          {/* Policies & Guarantees */}
          <div className="border-t border-[#E4E0D8] pt-5 space-y-3 text-xs text-[#57534E]">
            <div className="flex items-start gap-2.5">
              <Truck className="w-4 h-4 text-[#0B4F3A] shrink-0 mt-0.5" />
              <div>
                <p className="text-[#171614] font-medium">Nationwide Nigerian delivery</p>
                <p className="mt-0.5">{vendor?.shippingPolicy || 'Dispatches within 1–2 business days across all 36 states and FCT.'}</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-[#0B4F3A] shrink-0 mt-0.5" />
              <div>
                <p className="text-[#171614] font-medium">Pre-paid Paystack protection &amp; stock lock</p>
                <p className="mt-0.5">{vendor?.returnPolicy || 'Returns accepted within 7 days for unused items. Cancel anytime before courier dispatch.'}</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Verified Buyer Reviews */}
      <section className="mt-20 pt-14 border-t border-[#E4E0D8]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
          <div className="lg:col-span-4">
            <p className="text-xs uppercase tracking-[0.14em] text-[#57534E] mb-2">Verified Buyers</p>
            <h2 className="font-serif text-2xl sm:text-3xl font-medium text-[#171614]">Customer reviews</h2>
            <div className="mt-4 flex items-baseline gap-3">
              <span className="font-mono text-4xl font-semibold tabular-nums text-[#171614]">
                {product.ratingCount > 0 ? product.ratingAvg.toFixed(1) : '—'}
              </span>
              <span className="text-xs text-[#57534E]">
                based on {product.ratingCount} verified {product.ratingCount === 1 ? 'review' : 'reviews'}
              </span>
            </div>

            <div className="mt-5 space-y-2">
              {ratingHistogram.map((row) => (
                <div key={row.star} className="flex items-center gap-2.5 text-xs">
                  <span className="w-8 font-mono tabular-nums text-[#57534E]">{row.star}★</span>
                  <div className="flex-1 h-2 bg-[#ECE8DF] overflow-hidden">
                    <div className="h-full bg-[#0B4F3A]" style={{ width: `${row.pct}%` }} />
                  </div>
                  <span className="w-7 text-right font-mono tabular-nums text-[#78716C]">{row.count}</span>
                </div>
              ))}
            </div>

            <p className="mt-5 text-xs text-[#78716C] leading-relaxed">
              Only buyers with a delivered order item can publish one review per purchase. Review your delivered items in{' '}
              <button type="button" onClick={() => navigate('/account')} className="text-[#0B4F3A] underline underline-offset-4 cursor-pointer">
                Account → Orders
              </button>
              .
            </p>
          </div>

          <div className="lg:col-span-8">
            {reviewsLoading ? (
              <p className="text-sm text-[#78716C]">Loading verified reviews…</p>
            ) : reviews.length === 0 ? (
              <div className="border border-[#E4E0D8] bg-white p-8 text-center">
                <p className="text-sm text-[#57534E]">No written reviews yet for this listing.</p>
              </div>
            ) : (
              <ul className="divide-y divide-[#E4E0D8]">
                {reviews.map((rev) => (
                  <li key={rev.orderItemId} className="py-6 first:pt-0">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-medium text-[#171614]">{rev.authorName}</span>
                        <span className="text-[#78716C]">·</span>
                        <span className="text-[#0B4F3A]">Verified purchase</span>
                      </div>
                      <span className="font-mono text-[11px] text-[#78716C]">
                        {formatLagosDateTime(rev.createdAtMs)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 mt-2">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <Star
                          key={n}
                          className={`w-3.5 h-3.5 ${
                            n <= rev.rating ? 'fill-[#B45309] text-[#B45309]' : 'text-[#D6D1C7]'
                          }`}
                        />
                      ))}
                    </div>
                    {rev.title && <p className="text-sm font-medium text-[#171614] mt-2">{rev.title}</p>}
                    <p className="text-sm leading-relaxed text-[#3F3D39] mt-1.5">{rev.comment}</p>
                    {rev.photoUrl && (
                      <div className="mt-3 w-28 h-20 border border-[#E4E0D8] overflow-hidden">
                        <SafeImage src={rev.photoUrl} alt={`Buyer photo by ${rev.authorName}`} />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      {/* Related Products */}
      {relatedProducts.length > 0 && (
        <section className="mt-16 pt-12 border-t border-[#E4E0D8]">
          <h2 className="font-serif text-2xl font-medium text-[#171614] mb-8">More in this category</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-7">
            {relatedProducts.map((rp) => (
              <ProductCard
                key={rp.id}
                product={rp}
                variants={rp.variantIds
                  .map((id) => catalog.variants.get(id))
                  .filter((v): v is NonNullable<typeof v> => Boolean(v))}
              />
            ))}
          </div>
        </section>
      )}

      {/* Mobile Sticky Bottom Buy Bar */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#FAF9F6]/95 backdrop-blur-sm border-t border-[#E4E0D8] px-4 py-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-[#57534E] truncate">{activeVariant?.optionLabel}</p>
          <p className="font-mono text-base font-semibold tabular-nums text-[#171614]">
            {activeVariant ? formatNaira(activeVariant.priceKobo * quantity) : formatNaira(product.minPriceKobo)}
          </p>
        </div>
        <button
          type="button"
          disabled={outOfStock}
          onClick={handleAdd}
          className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm font-medium disabled:opacity-45 shrink-0 cursor-pointer"
        >
          {outOfStock ? 'Sold out' : 'Add to bag'}
        </button>
      </div>
    </div>
  );
};
