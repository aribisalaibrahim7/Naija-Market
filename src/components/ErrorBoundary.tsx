import React from 'react';
import { getQuotaUpgradeUrl } from '../lib/firebase.ts';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  isQuota: boolean;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '', isQuota: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const raw = error?.message || 'An unexpected error occurred.';
    let friendly = raw;
    let isQuota = raw.toLowerCase().includes('resource-exhausted') || raw.toLowerCase().includes('quota');

    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.error === 'string') {
        if (parsed.error.toLowerCase().includes('permission')) {
          friendly = 'You do not have permission to view or update this record. Please sign in with the right account and try again.';
        } else if (parsed.error.toLowerCase().includes('quota') || parsed.error.toLowerCase().includes('resource-exhausted')) {
          isQuota = true;
          friendly = 'Daily database quota has been reached for this project.';
        } else {
          friendly = parsed.error;
        }
      }
    } catch {
      // Non-JSON error message
    }

    return { hasError: true, message: friendly, isQuota };
  }

  componentDidCatch(error: Error) {
    console.error('Application error caught by boundary:', error);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    const upgradeUrl = getQuotaUpgradeUrl();

    return (
      <div className="min-h-screen bg-[#FAF9F6] text-[#171614] flex items-center justify-center px-6 py-16">
        <div className="max-w-lg w-full border border-[#E4E0D8] bg-white p-8">
          <p className="text-xs uppercase tracking-[0.14em] text-[#57534E] mb-3">Naija Market</p>
          <h1 className="font-serif text-2xl font-medium tracking-tight text-balance mb-3">
            {this.state.isQuota ? 'Database quota temporarily reached' : 'Something interrupted this page'}
          </h1>
          <p className="text-sm leading-relaxed text-[#57534E] mb-6">{this.state.message}</p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '', isQuota: false });
                window.location.hash = '#/';
                window.location.reload();
              }}
              className="px-5 py-2.5 bg-[#0B4F3A] text-white text-sm font-medium hover:bg-[#083D2D] transition-colors cursor-pointer"
            >
              Reload marketplace
            </button>
            {this.state.isQuota && (
              <a
                href={upgradeUrl}
                target="_blank"
                rel="noreferrer"
                className="px-5 py-2.5 border border-[#171614] text-sm font-medium text-[#171614] hover:bg-[#F2F0EB] transition-colors"
              >
                Open Firebase console
              </a>
            )}
          </div>
        </div>
      </div>
    );
  }
}
