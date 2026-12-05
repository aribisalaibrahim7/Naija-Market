import React, { useState } from 'react';
import { Menu, X } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { getQuotaUpgradeUrl } from '../lib/firebase.ts';

interface StorefrontLayoutProps {
  children: React.ReactNode;
}

export const StorefrontLayout: React.FC<StorefrontLayoutProps> = ({ children }) => {
  const {
    route,
    navigate,
    profile,
    cartCount,
    setBagOpen,
    serverConfig,
    signInWithGoogle,
    authBusy,
    unreadCount,
    quotaExceeded,
  } = useApp();

  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isAdmin = profile?.role === 'ADMIN';
  const showTestBanner = !bannerDismissed && serverConfig.mode === 'test_simulator';

  const navItems: Array<{ label: string; to: string; active: boolean }> = [
    { label: 'Shop', to: '/search', active: route.startsWith('/search') || route.startsWith('/c/') || route.startsWith('/p/') },
    { label: 'Stores', to: '/stores', active: route.startsWith('/stores') },
    { label: 'Sell', to: '/vendor', active: route.startsWith('/vendor') },
    {
      label: unreadCount > 0 ? `Account (${unreadCount})` : 'Account',
      to: '/account',
      active: route.startsWith('/account'),
    },
  ];
  if (isAdmin) {
    navItems.push({ label: 'Admin', to: '/admin', active: route.startsWith('/admin') });
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-[#171614]">
      <div className="sticky top-0 z-40">
        {showTestBanner && (
          <div className="h-8 bg-[#171614] text-[#FAF9F6] px-4 flex items-center justify-between text-[11px] tracking-wide">
            <div className="w-5 shrink-0" />
            <p className="truncate text-center">
              Paystack Test Mode active — signed sandbox simulator enabled · prices in NGN (₦)
            </p>
            <button
              type="button"
              onClick={() => setBannerDismissed(true)}
              aria-label="Dismiss test mode banner"
              className="w-5 h-5 flex items-center justify-center text-[#FAF9F6]/70 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {quotaExceeded && (
          <div className="bg-[#7F1D1D] text-white px-4 py-1.5 text-xs text-center">
            Daily Firestore quota reached. Catalog browsing remains available;{' '}
            <a href={getQuotaUpgradeUrl()} target="_blank" rel="noreferrer" className="underline font-medium">
              review Firebase usage
            </a>
            .
          </div>
        )}

        <header className="h-14 bg-[#FAF9F6]/95 backdrop-blur-sm border-b border-[#E4E0D8]">
          <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
            {/* Zone 1: Clean wordmark */}
            <button
              type="button"
              onClick={() => navigate('/')}
              className="font-serif text-xl sm:text-[22px] font-medium tracking-tight text-[#171614] hover:text-[#0B4F3A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Naija Market
            </button>

            {/* Zone 2: Single-line text navigation */}
            <nav aria-label="Primary" className="hidden md:flex items-center gap-7">
              {navItems.map((item) => (
                <button
                  key={item.to}
                  type="button"
                  onClick={() => navigate(item.to)}
                  className={`text-sm whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    item.active
                      ? 'text-[#0B4F3A] font-medium underline underline-offset-[6px] decoration-[#0B4F3A]'
                      : 'text-[#57534E] hover:text-[#171614]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>

            {/* Zone 3: Single primary action CTA (+ mobile menu toggle) */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setBagOpen(true)}
                className="h-9 px-4 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer"
              >
                Bag ({cartCount})
              </button>
              <button
                type="button"
                onClick={() => setMobileMenuOpen((v) => !v)}
                aria-label="Toggle navigation menu"
                className="md:hidden h-9 w-9 flex items-center justify-center border border-[#D6D1C7] text-[#171614] cursor-pointer"
              >
                {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {mobileMenuOpen && (
            <div className="md:hidden bg-[#FAF9F6] border-b border-[#E4E0D8] px-4 py-3 space-y-1">
              {navItems.map((item) => (
                <button
                  key={item.to}
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    navigate(item.to);
                  }}
                  className={`block w-full text-left py-2 text-sm cursor-pointer ${
                    item.active ? 'text-[#0B4F3A] font-medium' : 'text-[#171614]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </header>
      </div>

      <main className="flex-1">{children}</main>

      <footer className="border-t border-[#E4E0D8] bg-[#F2F0EB] mt-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-10">
            <div className="md:col-span-5">
              <p className="font-serif text-xl font-medium text-[#171614] mb-3">Naija Market</p>
              <p className="text-sm leading-relaxed text-[#57534E] max-w-sm">
                Independent Nigerian makers, grocers, apothecaries, and studios — brought together with one verified
                Paystack checkout, automatic vendor payout splits, and atomic stock holds.
              </p>
              <p className="text-xs text-[#78716C] mt-4">
                All timestamps in Africa/Lagos (WAT) · Prices in integer Naira (NGN) · NDPA 2023 aligned (only masked last-4
                bank account digits stored).
              </p>
            </div>

            <div className="md:col-span-2 space-y-2.5 text-sm">
              <p className="text-xs uppercase tracking-[0.12em] text-[#57534E] font-medium mb-3">Shop</p>
              <button type="button" onClick={() => navigate('/c/fashion')} className="block text-[#171614] hover:text-[#0B4F3A] cursor-pointer">Fashion</button>
              <button type="button" onClick={() => navigate('/c/food-pantry')} className="block text-[#171614] hover:text-[#0B4F3A] cursor-pointer">Food &amp; Pantry</button>
              <button type="button" onClick={() => navigate('/c/beauty-wellness')} className="block text-[#171614] hover:text-[#0B4F3A] cursor-pointer">Beauty &amp; Wellness</button>
              <button type="button" onClick={() => navigate('/c/tech-audio')} className="block text-[#171614] hover:text-[#0B4F3A] cursor-pointer">Tech &amp; Audio</button>
              <button type="button" onClick={() => navigate('/c/home-craft')} className="block text-[#171614] hover:text-[#0B4F3A] cursor-pointer">Home &amp; Craft</button>
            </div>

            <div className="md:col-span-2 space-y-2.5 text-sm">
              <p className="text-xs uppercase tracking-[0.12em] text-[#57534E] font-medium mb-3">Marketplace</p>
              <button type="button" onClick={() => navigate('/stores')} className="block text-[#171614] hover:text-[#0B4F3A] cursor-pointer">Store directory</button>
              <button type="button" onClick={() => navigate('/vendor')} className="block text-[#171614] hover:text-[#0B4F3A] cursor-pointer">Vendor portal</button>
              <button type="button" onClick={() => navigate('/account')} className="block text-[#171614] hover:text-[#0B4F3A] cursor-pointer">Orders &amp; tracking</button>
              <button type="button" onClick={() => navigate('/cart')} className="block text-[#171614] hover:text-[#0B4F3A] cursor-pointer">Shopping bag</button>
              {isAdmin && (
                <button type="button" onClick={() => navigate('/admin')} className="block text-[#0B4F3A] font-medium cursor-pointer">Admin console</button>
              )}
            </div>

            <div className="md:col-span-3 space-y-3 text-sm">
              <p className="text-xs uppercase tracking-[0.12em] text-[#57534E] font-medium">Account</p>
              {profile ? (
                <div className="space-y-1">
                  <p className="text-[#171614] font-medium">{profile.displayName}</p>
                  <p className="text-xs text-[#57534E] break-all">{profile.email} · {profile.role}</p>
                  <button
                    type="button"
                    onClick={() => navigate('/account')}
                    className="mt-2 inline-block text-xs underline underline-offset-4 text-[#0B4F3A] cursor-pointer"
                  >
                    Manage account
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <p className="text-xs text-[#57534E] leading-relaxed">
                    Sign in with Google to save addresses, merge your guest bag, track multi-vendor deliveries, or open a store.
                  </p>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={signInWithGoogle}
                    className="px-4 py-2 border border-[#171614] text-xs font-medium text-[#171614] hover:bg-[#171614] hover:text-white transition-colors cursor-pointer"
                  >
                    {authBusy ? 'Signing in…' : 'Sign in with Google'}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="mt-12 pt-6 border-t border-[#DED9CE] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#78716C]">
            <p>© {new Date().getFullYear()} Naija Market. Pre-paid Paystack marketplace for Nigeria.</p>
            <p>
              {serverConfig.mode === 'live_api' ? 'Paystack Live API Connected' : 'Paystack Test Mode · No real funds charged'}
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
};
