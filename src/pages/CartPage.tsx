import React, { useMemo } from 'react';
import { Minus, Plus, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatNaira } from '../lib/money.ts';
import type { ResolvedCartItem } from '../lib/types.ts';
import { SafeImage } from '../components/SafeImage.tsx';

export const CartPage: React.FC = () => {
  const { resolvedCart, cartCount, cartSubtotalKobo, updateCartQty, removeFromCart, emptyCart, navigate, profile } =
    useApp();

  const grouped = useMemo(() => {
    const map = new Map<string, { vendorName: string; vendorSlug: string; city: string; state: string; items: ResolvedCartItem[] }>();
    for (const item of resolvedCart) {
      const cur = map.get(item.vendorId);
      if (cur) cur.items.push(item);
      else {
        map.set(item.vendorId, {
          vendorName: item.vendor.name,
          vendorSlug: item.vendor.slug,
          city: item.vendor.city,
          state: item.vendor.state,
          items: [item],
        });
      }
    }
    return [...map.entries()];
  }, [resolvedCart]);

  const hasBlockingWarning = resolvedCart.some((i) => i.warning === 'OUT_OF_STOCK' || i.warning === 'UNAVAILABLE');

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div className="pb-6 border-b border-[#E4E0D8] flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-3xl sm:text-4xl font-medium text-[#171614]">Shopping bag</h1>
          <p className="text-sm text-[#57534E] mt-1 tabular-nums">
            {cartCount === 0
              ? 'Your bag is currently empty.'
              : `${cartCount} ${cartCount === 1 ? 'item' : 'items'} across ${grouped.length} Nigerian ${
                  grouped.length === 1 ? 'store' : 'stores'
                } · Live prices resolved from inventory`}
          </p>
        </div>
        {resolvedCart.length > 0 && (
          <button
            type="button"
            onClick={emptyCart}
            className="text-xs text-[#78716C] hover:text-[#B91C1C] underline underline-offset-4 self-start sm:self-auto cursor-pointer"
          >
            Clear bag
          </button>
        )}
      </div>

      {resolvedCart.length === 0 ? (
        <div className="py-20 text-center">
          <p className="font-serif text-2xl text-[#171614] mb-2">Start building your basket</p>
          <p className="text-sm text-[#57534E] mb-6 max-w-md mx-auto">
            Your guest bag persists locally and merges automatically into your account when you sign in.
          </p>
          <button
            type="button"
            onClick={() => navigate('/search')}
            className="px-6 py-3 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] cursor-pointer"
          >
            Shop catalog
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 pt-8 items-start">
          <div className="lg:col-span-8 space-y-6">
            {grouped.map(([vendorId, group]) => {
              const storeSubtotal = group.items.reduce((acc, i) => acc + i.lineTotalKobo, 0);
              return (
                <section key={vendorId} className="border border-[#E4E0D8] bg-white">
                  <div className="px-5 py-3.5 bg-[#F2F0EB] border-b border-[#E4E0D8] flex items-center justify-between text-xs">
                    <div>
                      <button
                        type="button"
                        onClick={() => navigate(`/stores/${group.vendorSlug}`)}
                        className="font-medium text-[#171614] hover:text-[#0B4F3A] cursor-pointer"
                      >
                        {group.vendorName}
                      </button>
                      <span className="text-[#78716C] ml-2">
                        · Dispatches from {group.city}, {group.state}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-[#57534E]">{formatNaira(storeSubtotal)}</span>
                  </div>

                  <ul className="divide-y divide-[#E4E0D8]">
                    {group.items.map((item) => (
                      <li key={item.variantId} className="p-5 flex flex-col sm:flex-row gap-4">
                        <div className="w-28 h-20 shrink-0 bg-[#ECE8DF] border border-[#E4E0D8] overflow-hidden">
                          <SafeImage
                            src={item.product.images[0]}
                            alt={item.product.title}
                            cropClass={item.product.imageCrop || 'object-center'}
                          />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <button
                                type="button"
                                onClick={() => navigate(`/p/${item.product.slug}`)}
                                className="text-base font-medium text-[#171614] hover:text-[#0B4F3A] text-left cursor-pointer"
                              >
                                {item.product.title}
                              </button>
                              <p className="text-xs text-[#57534E] mt-0.5">
                                {item.variant.optionLabel} · SKU <span className="font-mono">{item.variant.sku}</span>
                              </p>
                            </div>
                            <span className="font-mono text-sm font-semibold tabular-nums text-[#171614] shrink-0">
                              {formatNaira(item.lineTotalKobo)}
                            </span>
                          </div>

                          {item.warning && (
                            <p className="mt-2 text-xs font-medium text-[#B91C1C]">
                              {item.warning === 'OUT_OF_STOCK'
                                ? 'This variant just sold out. Remove it before proceeding to checkout.'
                                : item.warning === 'UNAVAILABLE'
                                ? 'This listing is temporarily unavailable.'
                                : `Live stock changed — only ${item.variant.quantityAvailable} left.`}
                            </p>
                          )}

                          <div className="mt-4 flex items-center justify-between">
                            <div className="inline-flex items-center border border-[#D6D1C7]">
                              <button
                                type="button"
                                onClick={() => updateCartQty(item.variantId, item.quantity - 1)}
                                aria-label="Decrease quantity"
                                className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:text-[#171614] cursor-pointer"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="w-8 text-center font-mono text-xs tabular-nums">{item.quantity}</span>
                              <button
                                type="button"
                                onClick={() => updateCartQty(item.variantId, item.quantity + 1)}
                                disabled={item.quantity >= item.variant.quantityAvailable}
                                aria-label="Increase quantity"
                                className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:text-[#171614] disabled:opacity-35 cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div className="flex items-center gap-4 text-xs text-[#78716C]">
                              <span className="font-mono tabular-nums">{formatNaira(item.variant.priceKobo)} each</span>
                              <button
                                type="button"
                                onClick={() => removeFromCart(item.variantId)}
                                className="inline-flex items-center gap-1 hover:text-[#B91C1C] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Remove
                              </button>
                            </div>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>

          <aside className="lg:col-span-4 border border-[#E4E0D8] bg-white p-6 space-y-4 lg:sticky lg:top-24">
            <h2 className="font-serif text-xl font-medium text-[#171614]">Order summary</h2>
            <div className="space-y-2 text-sm border-b border-[#E4E0D8] pb-4">
              <div className="flex justify-between">
                <span className="text-[#57534E]">Items ({cartCount})</span>
                <span className="font-mono tabular-nums text-[#171614]">{formatNaira(cartSubtotalKobo)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#57534E]">Delivery ({grouped.length} {grouped.length === 1 ? 'shipment' : 'shipments'})</span>
                <span className="text-xs text-[#78716C]">Calculated by state</span>
              </div>
            </div>
            <p className="text-xs text-[#57534E] leading-relaxed">
              Only variant IDs and quantities are stored in your bag. Final prices, delivery fees, and stock are verified
              inside an atomic transaction at checkout.
            </p>
            <button
              type="button"
              disabled={hasBlockingWarning}
              onClick={() => navigate('/checkout')}
              className="w-full py-3 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {profile ? 'Continue to checkout' : 'Sign in & checkout'}
            </button>
            <button
              type="button"
              onClick={() => navigate('/search')}
              className="w-full py-2.5 border border-[#D6D1C7] text-xs font-medium text-[#171614] hover:bg-[#F2F0EB] cursor-pointer"
            >
              Continue shopping
            </button>
          </aside>
        </div>
      )}
    </div>
  );
};
