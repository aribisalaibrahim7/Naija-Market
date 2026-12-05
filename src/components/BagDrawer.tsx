import React, { useMemo } from 'react';
import { Minus, Plus, Trash2, X } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatNaira } from '../lib/money.ts';
import type { ResolvedCartItem } from '../lib/types.ts';
import { SafeImage } from './SafeImage.tsx';

export const BagDrawer: React.FC = () => {
  const { bagOpen, setBagOpen, resolvedCart, cartCount, cartSubtotalKobo, updateCartQty, removeFromCart, navigate } =
    useApp();

  const groupedByVendor = useMemo(() => {
    const map = new Map<string, { vendorName: string; vendorSlug: string; items: ResolvedCartItem[] }>();
    for (const item of resolvedCart) {
      const existing = map.get(item.vendorId);
      if (existing) {
        existing.items.push(item);
      } else {
        map.set(item.vendorId, {
          vendorName: item.vendor.name,
          vendorSlug: item.vendor.slug,
          items: [item],
        });
      }
    }
    return [...map.entries()];
  }, [resolvedCart]);

  if (!bagOpen) return null;

  const hasBlockingWarning = resolvedCart.some((i) => i.warning === 'OUT_OF_STOCK' || i.warning === 'UNAVAILABLE');

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Shopping bag">
      <div
        className="fixed inset-0 bg-[#171614]/35 transition-opacity"
        onClick={() => setBagOpen(false)}
      />

      <div className="relative z-10 w-full max-w-md bg-[#FAF9F6] border-l border-[#E4E0D8] h-full flex flex-col">
        <div className="px-6 py-4 border-b border-[#E4E0D8] flex items-center justify-between">
          <div>
            <h2 className="font-serif text-xl font-medium text-[#171614]">Your bag</h2>
            <p className="text-xs text-[#57534E] tabular-nums">
              {cartCount === 0
                ? 'Empty'
                : `${cartCount} ${cartCount === 1 ? 'item' : 'items'} · ${groupedByVendor.length} ${
                    groupedByVendor.length === 1 ? 'store' : 'stores'
                  }`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setBagOpen(false)}
            aria-label="Close bag"
            className="p-2 text-[#57534E] hover:text-[#171614] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 divide-y divide-[#E4E0D8]">
          {resolvedCart.length === 0 ? (
            <div className="py-16 text-center">
              <p className="font-serif text-lg text-[#171614] mb-2">Nothing in your bag yet</p>
              <p className="text-sm text-[#57534E] mb-6">
                Browse curated fashion, pantry goods, skincare, audio, and craft from verified Nigerian sellers.
              </p>
              <button
                type="button"
                onClick={() => {
                  setBagOpen(false);
                  navigate('/search');
                }}
                className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] transition-colors cursor-pointer"
              >
                Explore catalog
              </button>
            </div>
          ) : (
            groupedByVendor.map(([vendorId, group]) => (
              <div key={vendorId} className="py-4 first:pt-0">
                <div className="flex items-center justify-between mb-3">
                  <button
                    type="button"
                    onClick={() => {
                      setBagOpen(false);
                      navigate(`/stores/${group.vendorSlug}`);
                    }}
                    className="text-xs uppercase tracking-[0.12em] font-medium text-[#57534E] hover:text-[#0B4F3A] cursor-pointer"
                  >
                    {group.vendorName}
                  </button>
                  <span className="text-[11px] text-[#78716C]">Separate shipment</span>
                </div>

                <ul className="space-y-4">
                  {group.items.map((item) => (
                    <li key={item.variantId} className="flex gap-3.5">
                      <div className="w-20 h-16 shrink-0 bg-[#ECE8DF] border border-[#E4E0D8] overflow-hidden">
                        <SafeImage
                          src={item.product.images[0]}
                          alt={item.product.title}
                          cropClass={item.product.imageCrop || 'object-center'}
                          fallbackLabel={item.vendor.name}
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setBagOpen(false);
                              navigate(`/p/${item.product.slug}`);
                            }}
                            className="text-sm font-medium text-[#171614] hover:text-[#0B4F3A] text-left line-clamp-1 cursor-pointer"
                          >
                            {item.product.title}
                          </button>
                          <button
                            type="button"
                            onClick={() => removeFromCart(item.variantId)}
                            aria-label={`Remove ${item.product.title}`}
                            className="text-[#78716C] hover:text-[#B91C1C] p-0.5 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <p className="text-xs text-[#57534E] mt-0.5">{item.variant.optionLabel}</p>

                        {item.warning && (
                          <p className="text-[11px] font-medium text-[#B91C1C] mt-1">
                            {item.warning === 'OUT_OF_STOCK'
                              ? 'Out of stock — remove to continue'
                              : item.warning === 'UNAVAILABLE'
                              ? 'No longer available'
                              : `Only ${item.variant.quantityAvailable} available right now`}
                          </p>
                        )}

                        <div className="flex items-center justify-between mt-2">
                          <div className="inline-flex items-center border border-[#D6D1C7] bg-white">
                            <button
                              type="button"
                              onClick={() => updateCartQty(item.variantId, item.quantity - 1)}
                              aria-label="Decrease quantity"
                              className="w-7 h-7 flex items-center justify-center text-[#57534E] hover:text-[#171614] cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="w-7 text-center font-mono text-xs tabular-nums">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateCartQty(item.variantId, item.quantity + 1)}
                              disabled={item.quantity >= item.variant.quantityAvailable}
                              aria-label="Increase quantity"
                              className="w-7 h-7 flex items-center justify-center text-[#57534E] hover:text-[#171614] disabled:opacity-35 cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                          <span className="font-mono text-sm font-medium tabular-nums text-[#171614]">
                            {formatNaira(item.lineTotalKobo)}
                          </span>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>

        {resolvedCart.length > 0 && (
          <div className="px-6 py-5 border-t border-[#E4E0D8] bg-white space-y-3">
            <div className="flex items-baseline justify-between">
              <span className="text-sm text-[#57534E]">Live item subtotal</span>
              <span className="font-mono text-base font-semibold tabular-nums text-[#171614]">
                {formatNaira(cartSubtotalKobo)}
              </span>
            </div>
            <p className="text-xs text-[#78716C]">
              Per-store delivery fees calculate by Nigerian state at checkout. Stock is held atomically once checkout starts.
            </p>
            <div className="grid grid-cols-1 gap-2 pt-1">
              <button
                type="button"
                disabled={hasBlockingWarning}
                onClick={() => {
                  setBagOpen(false);
                  navigate('/checkout');
                }}
                className="w-full py-3 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] disabled:opacity-45 transition-colors cursor-pointer"
              >
                Proceed to checkout
              </button>
              <button
                type="button"
                onClick={() => {
                  setBagOpen(false);
                  navigate('/cart');
                }}
                className="w-full py-2.5 border border-[#D6D1C7] text-sm text-[#171614] hover:bg-[#F2F0EB] transition-colors cursor-pointer"
              >
                View full bag
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
