import React, { useMemo, useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { nairaToKobo } from '../lib/money.ts';
import { ProductCard } from '../components/ProductCard.tsx';

interface CatalogPageProps {
  categorySlug?: string;
}

const PAGE_SIZE = 12;

export const CatalogPage: React.FC<CatalogPageProps> = ({ categorySlug }) => {
  const { catalog, queryParams, navigate } = useApp();

  const initialQ = queryParams.get('q') || '';
  const [searchText, setSearchText] = useState(initialQ);
  const [minPriceNaira, setMinPriceNaira] = useState(queryParams.get('min') || '');
  const [maxPriceNaira, setMaxPriceNaira] = useState(queryParams.get('max') || '');
  const [minRating, setMinRating] = useState<number>(Number(queryParams.get('rating') || 0));
  const [inStockOnly, setInStockOnly] = useState(queryParams.get('instock') === '1');
  const [selectedVendorId, setSelectedVendorId] = useState(queryParams.get('vendor') || '');
  const [sortBy, setSortBy] = useState<'relevance' | 'price_asc' | 'price_desc' | 'rating' | 'newest'>(
    (queryParams.get('sort') as 'relevance' | 'price_asc' | 'price_desc' | 'rating' | 'newest') || 'relevance'
  );
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const parentCategories = useMemo(
    () => catalog.categories.filter((c) => !c.parentId).sort((a, b) => a.sortOrder - b.sortOrder),
    [catalog.categories]
  );

  const childMap = useMemo(() => {
    const map = new Map<string, typeof catalog.categories>();
    for (const c of catalog.categories) {
      if (c.parentId) {
        const list = map.get(c.parentId) || [];
        list.push(c);
        map.set(c.parentId, list.sort((a, b) => a.sortOrder - b.sortOrder));
      }
    }
    return map;
  }, [catalog.categories]);

  const activeCategory = useMemo(
    () => (categorySlug ? catalog.categories.find((c) => c.slug === categorySlug) : undefined),
    [catalog.categories, categorySlug]
  );

  const activeVendors = useMemo(
    () => catalog.vendors.filter((v) => v.status === 'ACTIVE').sort((a, b) => a.name.localeCompare(b.name)),
    [catalog.vendors]
  );

  const getProductVariants = (productId: string, variantIds: string[]) =>
    variantIds
      .map((id) => catalog.variants.get(id))
      .filter((v): v is NonNullable<typeof v> => Boolean(v && v.productId === productId));

  const filteredProducts = useMemo(() => {
    const tokens = searchText
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const minKobo = minPriceNaira.trim() ? nairaToKobo(Math.max(0, Number(minPriceNaira) || 0)) : null;
    const maxKobo = maxPriceNaira.trim() ? nairaToKobo(Math.max(0, Number(maxPriceNaira) || 0)) : null;

    const scored = catalog.products
      .filter((p) => p.status === 'ACTIVE')
      .map((p) => {
        const vars = getProductVariants(p.id, p.variantIds);
        const totalStock = vars.reduce((s, v) => s + v.quantityAvailable, 0);
        const minPrice = vars.length > 0 ? Math.min(...vars.map((v) => v.priceKobo)) : p.minPriceKobo;

        if (categorySlug) {
          const matchesCat = p.categorySlug === categorySlug || p.parentCategorySlug === categorySlug;
          if (!matchesCat) return null;
        }
        if (selectedVendorId && p.vendorId !== selectedVendorId) return null;
        if (inStockOnly && totalStock <= 0) return null;
        if (minRating > 0 && p.ratingAvg < minRating) return null;
        if (minKobo !== null && minPrice < minKobo) return null;
        if (maxKobo !== null && minPrice > maxKobo) return null;

        let score = p.featured ? 2 : 0;
        if (tokens.length > 0) {
          const skuStr = vars.map((v) => `${v.sku} ${v.optionLabel}`).join(' ').toLowerCase();
          const titleL = p.title.toLowerCase();
          const descL = p.description.toLowerCase();
          const vendorL = p.vendorName.toLowerCase();
          const catL = `${p.categorySlug} ${p.parentCategorySlug} ${p.origin || ''}`.toLowerCase();
          for (const tk of tokens) {
            if (titleL.includes(tk)) score += 6;
            else if (vendorL.includes(tk)) score += 4;
            else if (skuStr.includes(tk)) score += 4;
            else if (catL.includes(tk)) score += 3;
            else if (descL.includes(tk)) score += 1;
            else return null;
          }
        }
        return { product: p, vars, minPrice, score };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    scored.sort((a, b) => {
      switch (sortBy) {
        case 'price_asc':
          return a.minPrice - b.minPrice || a.product.id.localeCompare(b.product.id);
        case 'price_desc':
          return b.minPrice - a.minPrice || a.product.id.localeCompare(b.product.id);
        case 'rating':
          return b.product.ratingAvg - a.product.ratingAvg || b.product.ratingCount - a.product.ratingCount;
        case 'newest':
          return (b.product.createdAtMs || 0) - (a.product.createdAtMs || 0) || b.product.id.localeCompare(a.product.id);
        default:
          return b.score - a.score || b.product.ratingAvg - a.product.ratingAvg || a.product.id.localeCompare(b.product.id);
      }
    });

    return scored;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog.products, catalog.variants, categorySlug, searchText, minPriceNaira, maxPriceNaira, minRating, inStockOnly, selectedVendorId, sortBy]);

  const pageItems = filteredProducts.slice(0, visibleCount);
  const hasMore = visibleCount < filteredProducts.length;
  const cursorId = pageItems.length > 0 ? pageItems[pageItems.length - 1].product.id : null;

  const resetFilters = () => {
    setSearchText('');
    setMinPriceNaira('');
    setMaxPriceNaira('');
    setMinRating(0);
    setInStockOnly(false);
    setSelectedVendorId('');
    setSortBy('relevance');
    setVisibleCount(PAGE_SIZE);
    if (categorySlug) navigate('/search');
  };

  const hasActiveFilters = Boolean(
    searchText.trim() || minPriceNaira || maxPriceNaira || minRating > 0 || inStockOnly || selectedVendorId || categorySlug
  );

  const filterPanel = (
    <div className="space-y-7 text-sm">
      {/* Nested Category Tree */}
      <div>
        <p className="text-xs uppercase tracking-[0.12em] font-medium text-[#57534E] mb-3">Categories</p>
        <ul className="space-y-1.5">
          <li>
            <button
              type="button"
              onClick={() => {
                setVisibleCount(PAGE_SIZE);
                navigate('/search');
              }}
              className={`w-full text-left py-1 cursor-pointer ${
                !categorySlug ? 'text-[#0B4F3A] font-medium' : 'text-[#171614] hover:text-[#0B4F3A]'
              }`}
            >
              All categories
            </button>
          </li>
          {parentCategories.map((parent) => {
            const kids = childMap.get(parent.id) || [];
            const parentActive = categorySlug === parent.slug;
            return (
              <li key={parent.id} className="pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setVisibleCount(PAGE_SIZE);
                    navigate(`/c/${parent.slug}`);
                  }}
                  className={`w-full text-left py-1 cursor-pointer ${
                    parentActive ? 'text-[#0B4F3A] font-medium' : 'text-[#171614] hover:text-[#0B4F3A]'
                  }`}
                >
                  {parent.name}
                </button>
                {kids.length > 0 && (
                  <ul className="pl-3.5 mt-0.5 space-y-1 border-l border-[#E4E0D8]">
                    {kids.map((child) => (
                      <li key={child.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setVisibleCount(PAGE_SIZE);
                            navigate(`/c/${child.slug}`);
                          }}
                          className={`w-full text-left py-0.5 text-xs cursor-pointer ${
                            categorySlug === child.slug
                              ? 'text-[#0B4F3A] font-medium'
                              : 'text-[#57534E] hover:text-[#171614]'
                          }`}
                        >
                          {child.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {/* Price Range */}
      <div className="pt-5 border-t border-[#E4E0D8]">
        <p className="text-xs uppercase tracking-[0.12em] font-medium text-[#57534E] mb-3">Price range (₦ NGN)</p>
        <div className="grid grid-cols-2 gap-2">
          <input
            type="number"
            min="0"
            placeholder="Min ₦"
            value={minPriceNaira}
            onChange={(e) => {
              setMinPriceNaira(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            className="w-full px-2.5 py-2 border border-[#D6D1C7] bg-white font-mono text-xs tabular-nums focus:outline-none focus:border-[#0B4F3A]"
          />
          <input
            type="number"
            min="0"
            placeholder="Max ₦"
            value={maxPriceNaira}
            onChange={(e) => {
              setMaxPriceNaira(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            className="w-full px-2.5 py-2 border border-[#D6D1C7] bg-white font-mono text-xs tabular-nums focus:outline-none focus:border-[#0B4F3A]"
          />
        </div>
      </div>

      {/* Rating Filter */}
      <div className="pt-5 border-t border-[#E4E0D8]">
        <p className="text-xs uppercase tracking-[0.12em] font-medium text-[#57534E] mb-3">Minimum rating</p>
        <div className="space-y-1.5">
          {[0, 4.5, 4, 3].map((r) => (
            <label key={r} className="flex items-center gap-2 text-xs text-[#171614] cursor-pointer">
              <input
                type="radio"
                name="min-rating"
                checked={minRating === r}
                onChange={() => {
                  setMinRating(r);
                  setVisibleCount(PAGE_SIZE);
                }}
                className="accent-[#0B4F3A]"
              />
              {r === 0 ? 'Any rating' : `${r.toFixed(r % 1 ? 1 : 0)}★ & above`}
            </label>
          ))}
        </div>
      </div>

      {/* Store Filter */}
      <div className="pt-5 border-t border-[#E4E0D8]">
        <label htmlFor="vendor-filter" className="block text-xs uppercase tracking-[0.12em] font-medium text-[#57534E] mb-3">
          Store
        </label>
        <select
          id="vendor-filter"
          value={selectedVendorId}
          onChange={(e) => {
            setSelectedVendorId(e.target.value);
            setVisibleCount(PAGE_SIZE);
          }}
          className="w-full px-2.5 py-2 border border-[#D6D1C7] bg-white text-xs text-[#171614] focus:outline-none focus:border-[#0B4F3A]"
        >
          <option value="">All Nigerian stores</option>
          {activeVendors.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name} ({v.state})
            </option>
          ))}
        </select>
      </div>

      {/* In Stock Toggle */}
      <div className="pt-5 border-t border-[#E4E0D8]">
        <label className="flex items-center gap-2.5 text-xs text-[#171614] cursor-pointer">
          <input
            type="checkbox"
            checked={inStockOnly}
            onChange={(e) => {
              setInStockOnly(e.target.checked);
              setVisibleCount(PAGE_SIZE);
            }}
            className="accent-[#0B4F3A] w-4 h-4"
          />
          In stock right now only
        </label>
      </div>

      {hasActiveFilters && (
        <button
          type="button"
          onClick={resetFilters}
          className="w-full py-2 border border-[#171614] text-xs font-medium text-[#171614] hover:bg-[#171614] hover:text-white transition-colors cursor-pointer"
        >
          Clear all filters
        </button>
      )}
    </div>
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      {/* Header & Breadcrumb */}
      <div className="pb-6 border-b border-[#E4E0D8] flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs text-[#78716C] mb-2">
            <button type="button" onClick={() => navigate('/')} className="hover:text-[#0B4F3A] cursor-pointer">
              Home
            </button>
            {' / '}
            <button type="button" onClick={() => navigate('/search')} className="hover:text-[#0B4F3A] cursor-pointer">
              Shop
            </button>
            {activeCategory && (
              <>
                {' / '}
                <span className="text-[#171614]">{activeCategory.name}</span>
              </>
            )}
          </p>
          <h1 className="font-serif text-3xl sm:text-4xl font-medium tracking-tight text-[#171614]">
            {activeCategory ? activeCategory.name : searchText.trim() ? `Results for “${searchText.trim()}”` : 'All products'}
          </h1>
          {activeCategory?.description && (
            <p className="text-sm text-[#57534E] mt-1.5 max-w-2xl">{activeCategory.description}</p>
          )}
        </div>
        <p className="font-mono text-xs tabular-nums text-[#57534E]">
          {filteredProducts.length} {filteredProducts.length === 1 ? 'item' : 'items'}
        </p>
      </div>

      {/* Top Search & Sort Toolbar */}
      <div className="py-5 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md flex border border-[#D6D1C7] bg-white focus-within:border-[#0B4F3A]">
          <div className="pl-3 flex items-center text-[#78716C]">
            <Search className="w-4 h-4" />
          </div>
          <input
            type="text"
            value={searchText}
            onChange={(e) => {
              setSearchText(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            placeholder="Filter by name, store, material, or SKU…"
            className="flex-1 min-w-0 px-3 py-2 text-sm bg-transparent focus:outline-none"
          />
          {searchText && (
            <button
              type="button"
              onClick={() => setSearchText('')}
              aria-label="Clear search"
              className="px-2.5 text-[#78716C] hover:text-[#171614] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileFiltersOpen(true)}
            className="lg:hidden inline-flex items-center gap-1.5 px-3.5 py-2 border border-[#D6D1C7] bg-white text-xs font-medium text-[#171614] cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Filters
          </button>

          <label htmlFor="catalog-sort" className="text-xs text-[#57534E] whitespace-nowrap">
            Sort:
          </label>
          <select
            id="catalog-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="px-3 py-2 border border-[#D6D1C7] bg-white text-xs text-[#171614] focus:outline-none focus:border-[#0B4F3A]"
          >
            <option value="relevance">Relevance</option>
            <option value="price_asc">Price: low to high</option>
            <option value="price_desc">Price: high to low</option>
            <option value="rating">Highest rated</option>
            <option value="newest">Newest arrivals</option>
          </select>
        </div>
      </div>

      {/* Main Grid + Sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 pt-2">
        <aside className="hidden lg:block lg:col-span-3">{filterPanel}</aside>

        {mobileFiltersOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="fixed inset-0 bg-[#171614]/35" onClick={() => setMobileFiltersOpen(false)} />
            <div className="relative z-10 w-80 max-w-[85vw] bg-[#FAF9F6] h-full overflow-y-auto p-6 border-r border-[#E4E0D8]">
              <div className="flex items-center justify-between pb-4 mb-5 border-b border-[#E4E0D8]">
                <h2 className="font-serif text-lg font-medium">Filters</h2>
                <button
                  type="button"
                  onClick={() => setMobileFiltersOpen(false)}
                  className="p-1 text-[#57534E] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              {filterPanel}
            </div>
          </div>
        )}

        <div className="lg:col-span-9">
          {pageItems.length === 0 ? (
            <div className="border border-[#E4E0D8] bg-white py-16 px-6 text-center">
              <p className="font-serif text-xl text-[#171614] mb-2">No products match those filters</p>
              <p className="text-sm text-[#57534E] mb-6">
                Try broadening your price range, clearing search keywords, or browsing all Nigerian categories.
              </p>
              <button
                type="button"
                onClick={resetFilters}
                className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] cursor-pointer"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-10">
                {pageItems.map(({ product, vars }) => (
                  <ProductCard key={product.id} product={product} variants={vars} />
                ))}
              </div>

              <div className="mt-12 pt-6 border-t border-[#E4E0D8] flex flex-col sm:flex-row items-center justify-between gap-4">
                <p className="text-xs text-[#57534E] font-mono tabular-nums">
                  Showing {pageItems.length} of {filteredProducts.length}
                  {cursorId ? ` · cursor ${cursorId.slice(-6)}` : ''}
                </p>
                {hasMore && (
                  <button
                    type="button"
                    onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                    className="px-6 py-2.5 border border-[#171614] text-sm font-medium text-[#171614] hover:bg-[#171614] hover:text-white transition-colors cursor-pointer"
                  >
                    Load more products
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
