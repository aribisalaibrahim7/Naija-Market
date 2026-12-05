/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { AppProvider, useApp } from './context/AppContext.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { StorefrontLayout } from './components/StorefrontLayout.tsx';
import { BagDrawer } from './components/BagDrawer.tsx';
import { ToastStack } from './components/ToastStack.tsx';
import { HomePage } from './pages/HomePage.tsx';
import { CatalogPage } from './pages/CatalogPage.tsx';
import { ProductDetailPage } from './pages/ProductDetailPage.tsx';
import { StoresPage } from './pages/StoresPage.tsx';
import { CartPage } from './pages/CartPage.tsx';
import { CheckoutPage } from './pages/CheckoutPage.tsx';
import { AccountPage } from './pages/AccountPage.tsx';
import { VendorPage } from './pages/VendorPage.tsx';
import { AdminPage } from './pages/AdminPage.tsx';

const RouterView: React.FC = () => {
  const { route } = useApp();

  // Dedicated console layouts (flat single-elevation sidebar shells)
  if (route === '/vendor' || route.startsWith('/vendor/')) {
    return <VendorPage />;
  }
  if (route === '/admin' || route.startsWith('/admin/')) {
    return <AdminPage />;
  }

  let page: React.ReactNode;

  if (route === '/' || route === '') {
    page = <HomePage />;
  } else if (route === '/search') {
    page = <CatalogPage />;
  } else if (route.startsWith('/c/')) {
    const slug = decodeURIComponent(route.slice(3).split('/')[0] || '');
    page = <CatalogPage categorySlug={slug} />;
  } else if (route.startsWith('/p/')) {
    const slug = decodeURIComponent(route.slice(3).split('/')[0] || '');
    page = <ProductDetailPage slug={slug} />;
  } else if (route === '/stores') {
    page = <StoresPage />;
  } else if (route.startsWith('/stores/')) {
    const slug = decodeURIComponent(route.slice(8).split('/')[0] || '');
    page = <StoresPage slug={slug} />;
  } else if (route === '/cart') {
    page = <CartPage />;
  } else if (route === '/checkout') {
    page = <CheckoutPage mode="checkout" />;
  } else if (route.startsWith('/checkout/pay/')) {
    const ref = decodeURIComponent(route.slice('/checkout/pay/'.length).split('/')[0] || '');
    page = <CheckoutPage mode="simulator" referenceParam={ref} />;
  } else if (route === '/checkout/confirm') {
    page = <CheckoutPage mode="confirm" />;
  } else if (route === '/account' || route.startsWith('/account/')) {
    page = <AccountPage />;
  } else {
    page = <HomePage />;
  }

  return <StorefrontLayout>{page}</StorefrontLayout>;
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <RouterView />
        <BagDrawer />
        <ToastStack />
      </AppProvider>
    </ErrorBoundary>
  );
}
