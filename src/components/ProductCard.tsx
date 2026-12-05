import React, { useMemo, useState } from 'react';
import { Check, Plus, Star } from 'lucide-react';
import type { InventoryVariant, Product } from '../lib/types.ts';
import { formatNaira } from '../lib/money.ts';
import { useApp } from '../context/AppContext.tsx';
import { SafeImage } from './SafeImage.tsx';

interface ProductCardProps {
  product: Product;
  variants: InventoryVariant[];
}

export const ProductCard: React.FC<ProductCardProps> = ({ product, variants }) => {
  const { navigate, addToCart } = useApp();
  const [justAdded, setJustAdded] = useState(false);

  const summary = useMemo(() => {
    const activeVars = variants.length > 0 ? variants : [];
    const totalAvailable = activeVars.reduce((acc, v) => acc + v.quantityAvailable, 0);
    const defaultVariant = activeVars.find((v) => v.quantityAvailable > 0) || activeVars[0];
    const minPrice = activeVars.length > 0 ? Math.min(...activeVars.map((v) => v.priceKobo)) : product.minPriceKobo;
    const isLowStock =
      totalAvailable > 0 &&
      defaultVariant !== undefined &&
      totalAvailable <= Math.max(3, defaultVariant.lowStockThreshold);

    return { totalAvailable, defaultVariant, minPrice, isLowStock };
  }, [variants, product.minPriceKobo]);

  const handleQuickAdd = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!summary.defaultVariant || summary.defaultVariant.quantityAvailable <= 0) return;
    await addToCart(
      {
        variantId: summary.defaultVariant.variantId,
        productId: product.id,
        vendorId: product.vendorId,
        quantity: 1,
      },
      false
    );
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 1400);
  };

  const outOfStock = summary.totalAvailable <= 0;

  return (
    <article
      className="group flex flex-col bg-transparent transition-transform duration-200 hover:-translate-y-0.5 cursor-pointer"
      onClick={() => navigate(`/p/${product.slug}`)}
    >
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#ECE8DF] border border-[#E4E0D8]">
        <SafeImage
          src={product.images[0]}
          alt={product.title}
          cropClass={product.imageCrop || 'object-center'}
          fallbackLabel={product.vendorName}
          className={`w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.03] ${
            outOfStock ? 'opacity-65 grayscale-[25%]' : ''
          }`}
        />
        <button
          type="button"
          onClick={handleQuickAdd}
          disabled={outOfStock}
          aria-label={outOfStock ? `${product.title} is out of stock` : `Quick add ${product.title} to bag`}
          className={`absolute bottom-3 right-3 h-9 px-3 flex items-center gap-1.5 text-xs font-medium transition-all cursor-pointer ${
            outOfStock
              ? 'bg-[#FAF9F6]/90 text-[#78716C] border border-[#D6D1C7] cursor-not-allowed'
              : justAdded
              ? 'bg-[#0B4F3A] text-white border border-[#0B4F3A]'
              : 'bg-[#FAF9F6]/95 text-[#171614] border border-[#171614]/20 hover:bg-[#0B4F3A] hover:text-white hover:border-[#0B4F3A]'
          }`}
        >
          {outOfStock ? (
            'Sold out'
          ) : justAdded ? (
            <>
              <Check className="w-3.5 h-3.5" strokeWidth={2} />
              Added
            </>
          ) : (
            <>
              <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
              Add
            </>
          )}
        </button>
      </div>

      <div className="pt-3 flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2 text-xs text-[#57534E]">
          <span className="truncate">
            {product.vendorName}
            {product.origin ? ` · ${product.origin}` : ''}
          </span>
          {product.ratingCount > 0 && (
            <span className="inline-flex items-center gap-1 shrink-0 font-mono text-[11px] tabular-nums text-[#171614]">
              <Star className="w-3 h-3 fill-[#B45309] text-[#B45309]" />
              {product.ratingAvg.toFixed(1)}
            </span>
          )}
        </div>

        <h3 className="text-[15px] font-medium leading-snug text-[#171614] group-hover:text-[#0B4F3A] transition-colors line-clamp-1">
          {product.title}
        </h3>

        <div className="flex items-baseline justify-between gap-2 pt-0.5">
          <p className="font-mono text-sm font-medium tabular-nums text-[#171614]">
            {variants.length > 1 && product.minPriceKobo !== product.maxPriceKobo
              ? `From ${formatNaira(summary.minPrice)}`
              : formatNaira(summary.minPrice)}
          </p>
          {outOfStock ? (
            <span className="text-[11px] font-medium text-[#B91C1C]">Out of stock</span>
          ) : summary.isLowStock ? (
            <span className="text-[11px] font-medium text-[#B45309] tabular-nums">
              {summary.totalAvailable === 1 ? 'Last 1 left' : `Only ${summary.totalAvailable} left`}
            </span>
          ) : variants.length > 1 ? (
            <span className="text-[11px] text-[#78716C] tabular-nums">{variants.length} options</span>
          ) : null}
        </div>
      </div>
    </article>
  );
};
